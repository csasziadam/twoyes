// The phone on the website. The call itself is the line's own code, in line/ (see site/build.ts).
// This file rings, listens, speaks and shows. It sends nothing to any server.
import locales from "./line/locales-data.js";
import { BrowserCall } from "./line/sim/browser.js";

const $ = (id) => document.getElementById(id);

/** What a caller could say, step by step. A hint for visitors, and the made-up caller's part. */
const SAMPLES = {
  en: {
    what: "I haven't been paid for three weeks.",
    where: "It's a warehouse in Venlo, the company is Northfield Packing.",
    yes: "Yes.",
    to: "Send it to the labour inspectorate, please.",
    sms: "Text me a summary, please.",
    no: "No, thank you.",
  },
  pl: {
    what: "Od trzech tygodni nie dostaję wypłaty.",
    where: "To magazyn w Venlo, firma nazywa się Northfield Packing.",
    yes: "Tak.",
    to: "Proszę wysłać to do inspekcji pracy.",
    sms: "Proszę też wysłać mi SMS.",
    no: "Nie, dziękuję.",
  },
  hu: {
    what: "Három hete nem kapok fizetést.",
    where: "Egy raktárban, Venlóban, a cég neve Northfield Packing.",
    yes: "Igen.",
    to: "Küldje el a munkaügyi felügyeletnek.",
    sms: "Kérek egy összefoglalót SMS-ben.",
    no: "Nem, köszönöm.",
  },
  nl: {
    what: "Ik heb al drie weken geen loon gekregen.",
    where: "In een magazijn in Venlo, het bedrijf heet Northfield Packing.",
    yes: "Ja.",
    to: "Stuur het naar de arbeidsinspectie.",
    sms: "Stuur mij een samenvatting per sms.",
    no: "Nee, dank u.",
  },
};

const KINDS = {
  authority: "Send the report to the labour inspectorate?",
  employer: "Send the report to the employer?",
  sms: "Send a text message to the caller?",
};

const OUTCOMES = {
  sent: (by) => `Approved by ${by}. On a real line it would be sent now.`,
  rejected: (by) => `Not sent. ${by === "you" ? "You" : "The person on duty"} said no.`,
  expired: () => "Not sent. Nobody decided in time.",
  declined: () => "Not sent. The caller said no.",
  cancelled: () => "Not sent. The request was cancelled.",
};

const LOG = {
  "call.started": () => "Call started",
  "call.emergency": (e) => `Emergency: caller told to call ${e.number}`,
  "call.person_requested": () => "Caller asked for a person",
  "call.stopped": (e) => `STOPPED by ${e.by}`,
  "call.ended": () => "Call ended",
  "report.saved": (e) => `Report ${e.report} saved (${e.category})`,
  "approval.proposed": () => "Caller asked whether they want it sent",
  "approval.caller_agreed": () => "Caller said yes",
  "approval.caller_declined": () => "Caller said no",
  "approval.approved": (e) => `Approved by ${e.by}`,
  "approval.rejected": (e) => `Rejected by ${e.by}`,
  "approval.sent": () => "Only a test, so nothing was sent",
  "approval.expired": () => "Nobody decided, not sent",
  "approval.cancelled": () => "Request cancelled",
};

const COLLEAGUE = "a simulated colleague";
const COLLEAGUE_READS_MS = 7_000;
const CALLER_THINKS_MS = 900;
const RING_FOR_MS = 40_000;

const chosen = (name) => document.querySelector(`input[name="${name}"]:checked`).value;

// --- Voice -------------------------------------------------------------------------------

/**
 * The best voices first, and before all others those that work without a server.
 * A Mac also has joke voices such as "Boing", all of them en-US.
 */
function voicesFor(lang) {
  const score = ({ name, lang: own, localService }) =>
    (localService ? 8 : 0) +
    (/natural|premium|enhanced|google|siri/i.test(name) ? 4 : 0) +
    (/daniel|kate|serena|samantha|zosia|tünde|xander/i.test(name) ? 2 : 0) +
    (own.replace("_", "-") === lang ? 1 : 0);
  return (globalThis.speechSynthesis?.getVoices() ?? [])
    .filter((voice) => voice.lang.startsWith(lang.slice(0, 2)))
    .sort((a, b) => score(b) - score(a));
}

/** Speaks one sentence after the other. Without a voice for the language it only waits. */
class Speaker {
  muted = false;
  #queue = [];
  #now;
  #timer;
  #onQuiet;

  constructor(onQuiet) {
    this.#onQuiet = onQuiet;
  }

  get busy() {
    return this.#now !== undefined || this.#queue.length > 0;
  }

  /** The visitor may talk over what is being said, except over the sentences that matter most. */
  get canBeCut() {
    return [this.#now, ...this.#queue].every((item) => !item || item.interruptible);
  }

  say(text, lang, { interruptible = true, isCaller = false } = {}) {
    this.#queue.push({ text, lang, interruptible, isCaller, heard: 0 });
    if (!this.#now) this.#next();
  }

  /** Returns what was heard before the silence. */
  silence() {
    const heard = this.#now?.text.slice(0, this.#now.heard) ?? "";
    this.#queue = [];
    this.#now = undefined;
    clearTimeout(this.#timer);
    globalThis.speechSynthesis?.cancel();
    return heard;
  }

  mute(muted) {
    this.muted = muted;
    if (!muted || !this.#now) return;
    const item = this.#now;
    globalThis.speechSynthesis?.cancel();
    this.#wait(item, 600);
  }

  #next() {
    const item = this.#queue.shift();
    this.#now = item;
    if (!item) {
      this.#onQuiet();
      return;
    }
    const own = voicesFor(item.lang);
    const isMissing = own.length === 0 && globalThis.speechSynthesis?.getVoices().length > 0;
    const readingMs = Math.min(2_500, 400 + item.text.length * 18);
    if (this.muted || !globalThis.speechSynthesis || isMissing) {
      this.#wait(item, readingMs);
      return;
    }
    const speech = new SpeechSynthesisUtterance(item.text);
    speech.lang = item.lang;
    const voice = item.isCaller ? (own[1] ?? own[0]) : own[0];
    if (voice) speech.voice = voice;
    speech.pitch = item.isCaller ? 0.8 : 1;
    speech.rate = 1.05;
    speech.onboundary = (event) => (item.heard = event.charIndex);
    let isHeard = false;
    speech.onstart = () => (isHeard = true);
    speech.onend = () => {
      if (this.#now !== item || this.muted) return;
      // Some browsers "end" at once because they have no sound. Then there must be time to read.
      if (isHeard) this.#done(item);
      else this.#wait(item, readingMs);
    };
    speech.onerror = ({ error }) => {
      const isOurs = error === "canceled" || error === "interrupted";
      if (!isOurs && this.#now === item) this.#wait(item, readingMs);
    };
    item.speech = speech;
    // Some browsers forget to say that they are done.
    this.#wait(item, 4_000 + item.text.length * 130);
    globalThis.speechSynthesis.speak(speech);
  }

  #wait(item, ms) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#done(item), ms);
  }

  #done(item) {
    if (this.#now !== item) return;
    clearTimeout(this.#timer);
    this.#next();
  }
}

const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;

/** Listens while it is switched on and the line is quiet, so that the line never hears itself. */
class Microphone {
  on = false;
  #recognition;
  #events;

  constructor(events) {
    this.#events = events;
  }

  switch(on) {
    this.on = on;
    if (!on) this.pause();
  }

  listen(lang) {
    if (!this.on || this.#recognition) return;
    const recognition = new Recognition();
    this.#recognition = recognition;
    recognition.lang = lang;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      if (this.#recognition !== recognition) return;
      const results = [...event.results];
      const text = results.map((result) => result[0].transcript).join(" ").trim();
      if (!results.at(-1).isFinal) return this.#events.onPart(text);
      this.pause();
      if (text) this.#events.onWords(text);
    };
    recognition.onerror = ({ error }) => {
      if (this.#recognition !== recognition || error === "no-speech" || error === "aborted") return;
      this.switch(false);
      this.#events.onProblem(error);
    };
    recognition.onend = () => {
      if (this.#recognition !== recognition) return;
      this.#recognition = undefined;
      setTimeout(() => this.#events.onQuiet(), 250);
    };
    try {
      recognition.start();
    } catch {
      this.#recognition = undefined;
    }
  }

  pause() {
    const recognition = this.#recognition;
    this.#recognition = undefined;
    recognition?.abort();
  }
}

// --- Ringing -----------------------------------------------------------------------------

let ringing;

function ring() {
  const sound = new AudioContext();
  const play = () => {
    const tone = sound.createOscillator();
    const volume = sound.createGain();
    tone.frequency.value = 425;
    volume.gain.setValueAtTime(0, sound.currentTime);
    volume.gain.linearRampToValueAtTime(0.12, sound.currentTime + 0.03);
    volume.gain.setValueAtTime(0.12, sound.currentTime + 0.97);
    volume.gain.linearRampToValueAtTime(0, sound.currentTime + 1);
    tone.connect(volume).connect(sound.destination);
    tone.start();
    tone.stop(sound.currentTime + 1);
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(700);
  };
  play();
  const repeat = setInterval(play, 3_000);
  const giveUp = setTimeout(() => show("idle"), RING_FOR_MS);
  return () => {
    clearInterval(repeat);
    clearTimeout(giveUp);
    void sound.close();
  };
}

function show(screen) {
  ringing?.();
  ringing = screen === "ringing" ? ring() : undefined;
  for (const name of ["idle", "ringing", "call"]) $(`screen-${name}`).hidden = name !== screen;
  $("play").classList.toggle("in-call", screen === "call");
  $("intro").hidden = screen === "call";
  $("desk").hidden = screen !== "call";
}

// --- One call ----------------------------------------------------------------------------

class Phone {
  #role = chosen("role");
  #language = chosen("language");
  #locale = locales.find((locale) => locale.id === this.#language);
  #speaker = new Speaker(() => this.#onQuiet());
  #microphone = new Microphone({
    onWords: (text) => this.say(text),
    onPart: (text) => ($("text").value = text),
    onQuiet: () => this.#listen(),
    onProblem: (error) => {
      $("text").value = "";
      $("note").textContent =
        error === "not-allowed" || error === "service-not-allowed"
          ? "The browser did not allow the microphone. You can type instead."
          : "Your browser could not listen. You can type instead.";
      this.#showMicrophone();
    },
  });
  #call;
  #isOver = false;
  /** Said while the line could not be interrupted. */
  #waiting;
  #colleague;
  #callerTimer;
  #startedAt = Date.now();
  #clock = setInterval(() => this.#showTime(), 1_000);
  #shownRequest;
  /** Approved text messages, and after how many sentences each of them came. */
  #texts = new Map();

  constructor() {
    const isDuty = this.#role === "duty";
    $("transcript").replaceChildren();
    $("outcome").textContent = "";
    $("note").textContent = "";
    $("text").value = "";
    $("text").lang = this.#language;
    $("again").hidden = true;
    $("mute").hidden = false;
    $("controls").hidden = isDuty;
    $("stop").hidden = !isDuty;
    $("hangup").hidden = isDuty;
    $("mic").hidden = !Recognition;
    $("mute").setAttribute("aria-pressed", "false");
    $("decide").hidden = !isDuty;
    $("desk-title").textContent = isDuty ? "You are on duty" : "Meanwhile, at the duty desk";
    $("idle").textContent = isDuty
      ? "A request appears here once the caller has said yes to it. You can press STOP at any time."
      : "A simulated colleague sits here. They see your request only after you have said yes to it.";
    if (!isDuty && !Recognition) {
      $("note").textContent = "This browser cannot turn speech into text, so please type.";
    }
    this.#call = new BrowserCall(locales, this.#language, {
      onSay: (text, lang, interruptible) => {
        this.#microphone.pause();
        this.#speaker.say(text, lang, { interruptible });
        queueMicrotask(() => this.#show());
      },
      onSilence: () => {
        clearTimeout(this.#callerTimer);
        this.#speaker.silence();
      },
      onEnd: () => {
        this.#isOver = true;
        queueMicrotask(() => {
          this.#show();
          if (!this.#speaker.busy) this.#finish();
        });
      },
      onChange: () => queueMicrotask(() => this.#show()),
    });
    this.#show();
  }

  get #isLive() {
    return !this.#isOver && this.#call.view.state === "live";
  }

  get #request() {
    return this.#call.approvals.findLast((approval) => approval.state !== "awaiting_caller");
  }

  say(text) {
    const words = text.trim();
    if (!words || !this.#isLive) return;
    $("text").value = "";
    if (this.#speaker.busy) {
      if (!this.#speaker.canBeCut) {
        this.#waiting = words;
        $("note").textContent = "This part cannot be talked over. You are next.";
        return;
      }
      this.#call.interrupted(this.#speaker.silence());
    }
    $("note").textContent = "";
    // "Press 1" and "press 0": here a key is a typed digit.
    if (/^\d$/.test(words)) this.#call.key(words);
    else this.#call.hears(words);
  }

  askForPerson() {
    if (!this.#isLive) return;
    if (this.#speaker.busy && this.#speaker.canBeCut) this.#speaker.silence();
    this.#call.key("0");
  }

  toggleMicrophone() {
    this.#microphone.switch(!this.#microphone.on);
    $("note").textContent = "";
    if (this.#microphone.on && this.#speaker.busy && this.#speaker.canBeCut) {
      this.#call.interrupted(this.#speaker.silence());
    }
    this.#listen();
  }

  toggleMute() {
    this.#speaker.mute(!this.#speaker.muted);
    $("mute").setAttribute("aria-pressed", String(this.#speaker.muted));
  }

  async decide(approve) {
    const request = this.#request;
    if (request?.state === "awaiting_duty") await this.#call.decide(request.id, approve, "you");
  }

  stop() {
    if (this.#isLive) this.#call.stop("you");
  }

  hangUp() {
    this.#speaker.silence();
    this.#isOver = true;
    this.#call.hangUp();
    this.#finish();
  }

  /** Nobody is speaking: the last sentence is over. */
  #onQuiet() {
    if (this.#isOver) return this.#finish();
    const words = this.#waiting;
    this.#waiting = undefined;
    if (words) return this.say(words);
    if (this.#role === "duty") return this.#letCallerAnswer();
    this.#listen();
  }

  #listen() {
    if (this.#isLive && !this.#speaker.busy) this.#microphone.listen(this.#locale.code);
    this.#showMicrophone();
  }

  /** The made-up caller's next sentence. While the person on duty decides, they wait. */
  #letCallerAnswer() {
    const [text] = this.#nextSamples();
    if (!text || !this.#isLive) return;
    clearTimeout(this.#callerTimer);
    this.#callerTimer = setTimeout(() => {
      if (!this.#isLive || this.#speaker.busy) return;
      const isSpoken = () => {
        if (!this.#isLive) return;
        this.#call.hears(text);
      };
      this.#speakAsCaller(text, isSpoken);
    }, CALLER_THINKS_MS);
  }

  #speakAsCaller(text, then) {
    const voice = new Speaker(then);
    voice.muted = this.#speaker.muted;
    this.#callerVoice = voice;
    this.#draft = text;
    this.#show();
    voice.say(text, this.#locale.code, { isCaller: true });
  }
  #callerVoice;
  #draft;

  /** What fits now. Nothing while somebody else has to act. */
  #nextSamples() {
    const { report, transcript, emergency } = this.#call.view;
    const say = SAMPLES[this.#language];
    const asked = this.#call.approvals.at(-1);
    if (emergency) return [];
    if (asked?.state === "awaiting_caller") return [say.yes];
    if (asked?.state === "awaiting_duty") return [];
    const rest = { authority: say.to, sms: say.sms };
    for (const { kind } of this.#call.approvals) delete rest[kind];
    if (asked) return [...Object.values(rest), say.no];
    if (report) return Object.values(rest);
    const answers = transcript.filter(({ who }) => who === "caller").length;
    return [[say.what, say.where][answers] ?? say.yes];
  }

  #finish() {
    clearInterval(this.#clock);
    clearTimeout(this.#colleague);
    clearTimeout(this.#callerTimer);
    this.#callerVoice?.silence();
    this.#microphone.switch(false);
    this.#draft = undefined;
    this.#show();
    if (this.#call.view.state !== "stopped") $("state").textContent = "Call ended";
    for (const id of ["controls", "stop", "hangup", "mute"]) $(id).hidden = true;
    $("again").hidden = false;
  }

  #showTime() {
    const seconds = Math.floor((Date.now() - this.#startedAt) / 1_000);
    const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    $("time").textContent = clock(seconds);
    const request = this.#request;
    if (request?.state !== "awaiting_duty") return;
    const left = Math.max(0, Math.ceil((new Date(request.expiresAt) - Date.now()) / 1_000));
    $("left").textContent =
      this.#role === "duty" ? `No answer means no. ${clock(left)} left.` : "Your colleague is reading it.";
  }

  #showMicrophone() {
    $("mic").setAttribute("aria-pressed", String(this.#microphone.on));
    $("mic").textContent = this.#microphone.on ? "Listening" : "Talk";
  }

  #show() {
    if (!this.#call) return;
    const { view } = this.#call;
    const heard = view.transcript.filter(({ who, text }) => who !== "note" && text);
    if (this.#draft && heard.findLast(({ who }) => who === "caller")?.text !== this.#draft) {
      if (this.#callerVoice?.busy) heard.push({ who: "caller", text: this.#draft });
    }
    if (view.state === "stopped") {
      const text = this.#locale.phrases.stopped.replace("{number}", this.#locale.spokenNumbers[112]);
      heard.push({ who: "agent", text });
    }
    for (const { id, kind, state, text } of this.#call.approvals) {
      if (kind !== "sms" || state !== "sent" || this.#texts.has(id)) continue;
      this.#texts.set(id, { after: heard.length, text });
    }
    for (const { after, text } of [...this.#texts.values()].reverse()) {
      heard.splice(after, 0, { who: "sms", text });
    }
    $("transcript").replaceChildren(
      ...heard.map(({ who, text }) => {
        const item = document.createElement("li");
        item.className = who;
        item.lang = this.#language;
        if (who === "sms") {
          const title = document.createElement("strong");
          title.lang = "en";
          title.textContent = "Text message, only shown here";
          item.append(title);
        }
        item.append(text);
        return item;
      }),
    );
    $("transcript").scrollTop = $("transcript").scrollHeight;
    $("log").replaceChildren(
      ...this.#call.log
        .filter(({ type }) => LOG[type])
        .map((entry) => {
          const item = document.createElement("li");
          item.textContent = LOG[entry.type](entry);
          return item;
        }),
    );
    $("hints").replaceChildren(
      ...(this.#isLive ? this.#nextSamples() : []).map((text) => {
        const button = document.createElement("button");
        button.type = "button";
        button.lang = this.#language;
        button.textContent = text;
        button.addEventListener("click", () => this.say(text));
        return button;
      }),
    );
    this.#showRequest();
    this.#showTime();
    if (view.state === "stopped") $("state").textContent = "Stopped by a person";
    if (this.#isOver) return;
    const isWaiting = this.#request?.state === "awaiting_duty";
    const waiting = this.#role === "duty" ? "Waiting for you" : "Waiting for the desk";
    $("state").textContent = view.emergency ? "Emergency" : isWaiting ? waiting : "On the line";
  }

  #showRequest() {
    const request = this.#request;
    const isOpen = request?.state === "awaiting_duty";
    $("request").hidden = !isOpen;
    $("idle").hidden = isOpen || this.#isOver;
    const outcome = OUTCOMES[request?.state];
    $("outcome").textContent = outcome ? outcome(request.decidedBy) : "";
    if (!isOpen || this.#shownRequest === request.id) return;
    this.#shownRequest = request.id;
    $("what").textContent = KINDS[request.kind];
    $("report").textContent = request.text;
    if (this.#role === "duty") {
      const isSmall = matchMedia("(max-width: 56rem)").matches;
      if (isSmall) $("request").scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    this.#colleague = setTimeout(() => {
      if (this.#isLive) void this.#call.decide(request.id, true, COLLEAGUE);
    }, COLLEAGUE_READS_MS);
  }
}

// --- Buttons -----------------------------------------------------------------------------

let phone;

function showChoice() {
  const isDuty = chosen("role") === "duty";
  $("begin").textContent = isDuty ? "Start my shift" : "Call me";
  $("ring-who").textContent = isDuty ? "A caller" : "TwoYes";
  $("ring-what").textContent = isDuty ? "is calling TwoYes" : "is calling you";
  $("answer").textContent = isDuty ? "Take the call" : "Answer";
}

for (const input of document.querySelectorAll('input[name="role"]')) {
  input.addEventListener("change", showChoice);
}
showChoice();
// Some browsers load their voices only after the first question.
globalThis.speechSynthesis?.getVoices();

$("begin").addEventListener("click", () => {
  show("ringing");
  $("answer").focus();
});
$("decline").addEventListener("click", () => show("idle"));
$("answer").addEventListener("click", () => {
  show("call");
  phone = new Phone();
  const top = $("screen-call").getBoundingClientRect();
  if (top.top < 0 || top.bottom > innerHeight) $("screen-call").scrollIntoView({ block: "center" });
});
$("again").addEventListener("click", () => show("idle"));
$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  phone.say($("text").value);
});
$("mic").addEventListener("click", () => phone.toggleMicrophone());
$("mute").addEventListener("click", () => phone.toggleMute());
$("person").addEventListener("click", () => phone.askForPerson());
$("hangup").addEventListener("click", () => phone.hangUp());
$("stop").addEventListener("click", () => phone.stop());
$("approve").addEventListener("click", () => phone.decide(true));
$("reject").addEventListener("click", () => phone.decide(false));
addEventListener("pagehide", () => globalThis.speechSynthesis?.cancel());
