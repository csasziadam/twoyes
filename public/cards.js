// Calls, requests and the log, as shown on the duty console and on the visitors' test page.
// Cards are created once and then only updated. A click that lands while new data arrives
// must still hit the same STOP button.

export const $ = (id) => document.getElementById(id);
// The test page lives under /try, the duty console at the top.
const API = location.pathname.startsWith("/try") ? "/try/api" : "/api";
const nameInput = $("name");
const callCards = new Map();
const approvalCards = new Map();

nameInput.value = localStorage.getItem("name") ?? "";
nameInput.addEventListener("input", () => {
  localStorage.setItem("name", nameInput.value);
  nameInput.classList.remove("missing");
});

const KINDS = {
  authority: "Send the report to the labour inspectorate",
  employer: "Send the report to the employer",
  sms: "Send a text message to the caller",
};

const OUTCOMES = {
  awaiting_caller: () => "The caller has not said yes yet.",
  approved: (a) => `Approved by ${a.decidedBy}, sending.`,
  sent: (a, isTest) =>
    `Approved by ${a.decidedBy}${isTest ? ". A test call, so it is not really sent." : " and sent."}`,
  rejected: (a) => `Not sent. ${a.decidedBy} said no.`,
  declined: () => "Not sent. The caller said no.",
  expired: () => "Not sent. Nobody decided in time.",
  cancelled: () => "Not sent. The request was cancelled.",
  failed: () => "Not sent. Sending failed.",
};

const STATES = {
  live: "On the line",
  stopped: "Stopped by a person",
  with_person: "Handed over to a person",
  ended: "Ended",
};

const LOG = {
  "call.started": "Call started",
  "call.language": (e) => `Language: ${e.language}`,
  "call.emergency": (e) => `Emergency, caller told to call ${e.number}`,
  "call.person_requested": "Caller asked for a person",
  "call.stopped": (e) => `STOPPED by ${e.by}`,
  "call.cut": "Call cut through Twilio",
  "call.time_limit": "Time limit reached, call ended",
  "call.test": "Test call: a visitor decides on it",
  "call.refused": (e) => `Call not taken: ${LIMITS[e.limit] ?? "usage could not be saved"}`,
  "call.ended": "Call ended",
  "report.saved": (e) => `Report ${e.report} saved (${e.category})`,
  "approval.proposed": (e) => `${e.approval}: ${KINDS[e.kind]}?`,
  "approval.caller_agreed": (e) => `${e.approval}: caller said yes`,
  "approval.caller_declined": (e) => `${e.approval}: caller said no`,
  "approval.approved": (e) => `${e.approval}: approved by ${e.by}`,
  "approval.rejected": (e) => `${e.approval}: rejected by ${e.by}`,
  "approval.sent": (e) =>
    e.test ? `${e.approval}: test call, not really sent` : `${e.approval}: sent`,
  "approval.expired": (e) => `${e.approval}: nobody decided, not sent`,
  "approval.cancelled": (e) => `${e.approval}: cancelled (${e.reason})`,
  "approval.failed": (e) => `${e.approval}: failed, not sent`,
};

const LIMITS = {
  callsAtOnce: "all lines are busy",
  callsPerNumber: "too many calls from this number today",
  callsPerDay: "today's calls are used up",
  minutesPerDay: "today's minutes are used up",
  modelRequestsPerDay: "today's model requests are used up",
};

export function showError(message) {
  $("error").textContent = message;
  $("error").hidden = !message;
}

export async function post(path, body) {
  const response = await fetch(API + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-safeline-duty": "1" },
    body: JSON.stringify({ ...body, by: nameInput.value }),
  });
  if (!response.ok) throw new Error(await response.text());
}

function make(templateId) {
  return $(templateId).content.firstElementChild.cloneNode(true);
}

/** Two buttons, female and male. The one in use is pressed. */
export function voiceButtons(holder, path) {
  for (const button of holder.querySelectorAll("button")) {
    button.addEventListener("click", async () => {
      try {
        await post(path, { voice: button.value });
        showError("");
      } catch (error) {
        showError(`The voice was not changed: ${error.message}`);
      }
    });
  }
}

export function showVoice(holder, voice) {
  for (const button of holder.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.value === voice));
  }
}

function newCallCard(callSid) {
  const card = make("call");
  voiceButtons(card.querySelector(".voice"), `/calls/${callSid}/voice`);
  const stop = card.querySelector(".stop");
  stop.addEventListener("click", async () => {
    stop.disabled = true;
    stop.textContent = "Stopping";
    try {
      await post(`/calls/${callSid}/stop`, {});
      showError("");
    } catch (error) {
      stop.disabled = false;
      stop.textContent = "STOP";
      showError(`STOP failed: ${error.message}. Try again, or hang up the phone.`);
    }
  });
  return card;
}

function newApprovalCard(id) {
  const card = make("approval");
  const buttons = card.querySelectorAll("button");
  const decide = async (approve) => {
    if (!nameInput.value.trim()) {
      nameInput.classList.add("missing");
      nameInput.focus();
      showError("Enter your name first. It goes into the decision log.");
      return;
    }
    for (const button of buttons) button.disabled = true;
    try {
      await post(`/approvals/${id}`, { approve });
      showError("");
    } catch (error) {
      for (const button of buttons) button.disabled = false;
      showError(error.message);
    }
  };
  card.querySelector(".approve").addEventListener("click", () => decide(true));
  card.querySelector(".reject").addEventListener("click", () => decide(false));
  return card;
}

function cardFor(cards, id, create) {
  if (!cards.has(id)) cards.set(id, create(id));
  return cards.get(id);
}

function updateApproval(approval, isTest) {
  const card = cardFor(approvalCards, approval.id, newApprovalCard);
  const waiting = approval.state === "awaiting_duty";
  card.classList.toggle("waiting", waiting);
  card.dataset.expires = waiting ? approval.expiresAt : "";
  card.querySelector("h3").textContent = KINDS[approval.kind];
  card.querySelector(".recipient").textContent = approval.address
    ? `To: ${approval.recipient} (${approval.address})`
    : `To: ${approval.recipient}`;
  card.querySelector("pre").textContent = approval.text;
  card.querySelector(".outcome").textContent = OUTCOMES[approval.state]?.(approval, isTest) ?? "";
  card.querySelector(".outcome").hidden = waiting;
  card.querySelector(".buttons").hidden = !waiting;
  return card;
}

function updateReport(list, report) {
  list.hidden = !report;
  if (!report) return;
  const rows = {
    Report: report.id,
    About: report.category,
    "What happened": report.summary,
    Where: report.location || "not given",
    Employer: report.employer || "not given",
    Name: report.callerName || "not given",
  };
  list.replaceChildren(
    ...Object.entries(rows).flatMap(([name, value]) => {
      const term = document.createElement("dt");
      const detail = document.createElement("dd");
      term.textContent = name;
      detail.textContent = value;
      return [term, detail];
    }),
  );
}

function updateTranscript(list, lines) {
  if (list.childElementCount === lines.length) return;
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  for (const line of lines.slice(list.childElementCount)) {
    const item = document.createElement("li");
    item.className = line.who;
    item.dataset.who = { caller: "Caller", agent: "SafeLine", note: "Duty" }[line.who];
    item.textContent = line.text;
    list.append(item);
  }
  if (atEnd) list.scrollTop = list.scrollHeight;
}

function updateCall(call, approvals) {
  const card = cardFor(callCards, call.callSid, newCallCard);
  const live = call.state === "live";
  const justEnded = !live && card.classList.contains("live");
  card.classList.toggle("live", live);

  card.querySelector(".who").textContent = `${call.language} · ${call.from}`;
  const facts = [
    ...(call.isTest ? ["Test call"] : []),
    STATES[call.state],
    `since ${new Date(call.startedAt).toLocaleTimeString()}`,
  ];
  if (call.latencies.length > 0) {
    const sorted = call.latencies.toSorted((a, b) => a - b);
    facts.push(`first word after ${sorted[Math.floor(sorted.length / 2)]} ms`);
  }
  card.querySelector(".facts").textContent = facts.join(" · ");

  const stop = card.querySelector(".stop");
  stop.hidden = !live;
  const voice = card.querySelector(".voice");
  voice.hidden = !live;
  showVoice(voice, call.voice);

  const alarms = [];
  if (call.emergency) alarms.push("Emergency: the caller was told which number to call.");
  if (call.wantsPerson) alarms.push("The caller wants to talk to a person.");
  const alarm = card.querySelector(".alarm");
  alarm.hidden = alarms.length === 0;
  alarm.textContent = alarms.join(" ");

  updateReport(card.querySelector(".report"), call.report);
  const transcript = card.querySelector(".transcript");
  updateTranscript(transcript, call.transcript);
  // A finished call gets a smaller box. Keep its last words in view.
  if (justEnded) transcript.scrollTop = transcript.scrollHeight;

  const holder = card.querySelector(".approvals");
  for (const approval of approvals.toReversed()) {
    const approvalCard = updateApproval(approval, call.isTest);
    if (approvalCard.parentElement !== holder) holder.prepend(approvalCard);
  }
  return card;
}

function update(state) {
  $("empty").hidden = state.calls.length > 0;

  // Old calls disappear from the line after a while, and all of them after a restart.
  for (const [callSid, card] of callCards) {
    if (state.calls.some((call) => call.callSid === callSid)) continue;
    card.remove();
    callCards.delete(callSid);
  }

  const holder = $("calls");
  for (const call of state.calls.toReversed()) {
    const card = updateCall(
      call,
      state.approvals.filter((a) => a.callSid === call.callSid),
    );
    if (card.parentElement !== holder) {
      holder.prepend(card);
      const transcript = card.querySelector(".transcript");
      transcript.scrollTop = transcript.scrollHeight;
    }
  }

  $("log").replaceChildren(
    ...state.log.map((entry) => {
      const item = document.createElement("li");
      const time = document.createElement("time");
      time.textContent = `${new Date(entry.at).toLocaleTimeString()} `;
      const text = LOG[entry.type] ?? entry.type;
      item.append(time, typeof text === "function" ? text(entry) : text);
      return item;
    }),
  );
  updateCountdowns();
}

function updateCountdowns() {
  for (const card of approvalCards.values()) {
    if (!card.dataset.expires) continue;
    const seconds = Math.max(0, Math.round((new Date(card.dataset.expires) - Date.now()) / 1000));
    card.querySelector(".left").textContent = `Not sent if nobody decides within ${seconds} s`;
  }
}
setInterval(updateCountdowns, 1000);

/** Shows the line from now on. `onRefused` runs if the server does not let us in (any more). */
export function connect({ onState, onRefused }) {
  const events = new EventSource(`${API}/events`);
  events.onopen = () => {
    $("offline").hidden = true;
  };
  events.onerror = () => {
    $("offline").hidden = false;
    // The browser tries again by itself, except after an answer like "sign in first".
    if (events.readyState === EventSource.CLOSED) onRefused?.();
  };
  events.onmessage = (event) => {
    const state = JSON.parse(event.data);
    update(state);
    onState(state);
  };
}
