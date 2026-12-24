// The simulated call on the website. It runs in the browser only and talks to no server.
// What the line says is taken from locales/en.json and src/llm/scripted.ts.

const $ = (id) => document.getElementById(id);

const REPORT = `Report SL-DEMO7
Subject: pay
What happened: I haven't been paid for three weeks.
Where: a warehouse in Venlo
Employer: Northfield Packing
Caller: wants to stay anonymous`;

const BEFORE = [
  ["line", "Hello, this is SafeLine, an automated assistant for people working abroad."],
  ["line", "For English, press 1, or just tell me what happened. To speak to a person, press 0."],
  ["caller", "I haven't been paid for three weeks."],
  ["line", "Okay. Where is this, and who do you work for?"],
  ["caller", "It's a warehouse in Venlo, the company is called Northfield Packing."],
  [
    "line",
    "Let me read that back. You said: I haven't been paid for three weeks. It's a warehouse in Venlo, the company is called Northfield Packing. Is that right?",
  ],
  ["caller", "Yes, that's right."],
  [
    "line",
    "Good, that's saved. I can send it to the labour inspectorate, send it to your employer, or text you a summary. Or we just keep it here. What would you like?",
    "Report SL-DEMO7 saved (pay)",
  ],
  ["caller", "Send it to the labour inspectorate, please."],
  [
    "line",
    "Before I do that: once your report goes to the labour inspectorate, nobody can take it back. Your name will not be in it.",
  ],
  ["line", "A person here also has to approve it. Shall I ask them? Yes or no?"],
  ["caller", "Yes."],
  [
    "line",
    "Thank you. I've asked the person on duty. Please stay on the line.",
    "Caller said yes",
  ],
];

const DECISIONS = {
  approve: {
    outcome: "You approved it. On a real line it would be sent now.",
    log: "Approved by you",
    line: "The person on duty said yes. Your report has gone to the labour inspectorate.",
  },
  reject: {
    outcome: "Not sent. You said no.",
    log: "Rejected by you",
    line: "The person on duty said no, so nothing was sent. Your report is still saved here.",
  },
  expire: {
    outcome: "Not sent. Nobody decided in time.",
    log: "Nobody decided, not sent",
    line: "Nobody on duty answered in time, so nothing was sent. Your report is still saved here.",
  },
};

const AFTER = [
  ["line", "Is there anything else?"],
  ["caller", "No, thank you."],
  ["line", "Thank you for calling. Take care, and goodbye."],
];

const STOPPED = "A person has stopped this call. If you are in danger, call 112.";
const MINUTES_TO_DECIDE = 2;
const WORD_MS = 130;
const PAUSE_MS = 550;

/** Aborted by STOP. Every wait and every word of the call depends on it. */
let call;
let decide;

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

function log(text) {
  const item = document.createElement("li");
  item.textContent = text;
  $("log").append(item);
}

function addLine(who) {
  const item = document.createElement("li");
  item.className = who;
  const name = document.createElement("span");
  name.className = "who";
  name.textContent = who === "line" ? "SafeLine" : "Caller";
  const words = document.createElement("span");
  item.append(name, words);
  $("transcript").append(item);
  return words;
}

function scrollDown() {
  $("transcript").scrollTop = $("transcript").scrollHeight;
}

async function say([who, text, entry], signal) {
  const words = addLine(who);
  try {
    for (const word of text.split(" ")) {
      words.textContent += (words.textContent ? " " : "") + word;
      scrollDown();
      await wait(WORD_MS, signal);
    }
  } catch (error) {
    words.textContent += " …";
    words.parentElement.classList.add("cut");
    throw error;
  }
  if (entry) log(entry);
  await wait(PAUSE_MS, signal);
}

async function askForDecision(signal) {
  $("report").textContent = REPORT;
  $("idle").hidden = true;
  $("request").hidden = false;
  $("state").textContent = "Waiting for your decision";
  const endsAt = Date.now() + MINUTES_TO_DECIDE * 60_000;
  const showTime = () => {
    const seconds = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    const rest = String(seconds % 60).padStart(2, "0");
    $("left").textContent = `No answer means no. ${Math.floor(seconds / 60)}:${rest} left.`;
    if (seconds === 0) decide?.("expire");
  };
  showTime();
  const clock = setInterval(showTime, 1000);
  try {
    return await new Promise((resolve, reject) => {
      decide = resolve;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  } finally {
    decide = undefined;
    clearInterval(clock);
    $("request").hidden = true;
  }
}

function endCall(state) {
  $("state").textContent = state;
  $("stop").disabled = true;
  $("start").disabled = false;
  $("start").textContent = "Start again";
  $("idle").hidden = false;
}

async function run() {
  call = new AbortController();
  const { signal } = call;
  $("transcript").replaceChildren();
  $("log").replaceChildren();
  $("outcome").textContent = "";
  $("start").disabled = true;
  $("stop").disabled = false;
  $("state").textContent = "On the line";
  log("Call started");
  let isWaiting = false;
  try {
    for (const line of BEFORE) await say(line, signal);
    isWaiting = true;
    const decision = DECISIONS[await askForDecision(signal)];
    isWaiting = false;
    $("state").textContent = "On the line";
    $("outcome").textContent = decision.outcome;
    log(decision.log);
    for (const line of [["line", decision.line], ...AFTER]) await say(line, signal);
    log("Call ended");
    endCall("Ended");
  } catch (error) {
    if (!signal.aborted) throw error;
    log("STOPPED by you");
    if (isWaiting) {
      $("outcome").textContent = "Not sent. The request was cancelled.";
      log("Request cancelled");
    }
    addLine("line").textContent = STOPPED;
    scrollDown();
    log("Call ended");
    endCall("Stopped by a person");
  }
}

$("start").addEventListener("click", run);
$("stop").addEventListener("click", () => call.abort());
$("approve").addEventListener("click", () => decide?.("approve"));
$("reject").addEventListener("click", () => decide?.("reject"));
$("skip").addEventListener("click", () => decide?.("expire"));
