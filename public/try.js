import { $, connect, post, showError, showVoice, voiceButtons } from "./cards.js";

const voice = $("call").content.querySelector(".voice").cloneNode(true);
$("voice").append(voice);
voiceButtons(voice, "/voice");

const CLOSED = {
  callsAtOnce: "All lines are busy right now. Please try again in a few minutes.",
  other: "Today's calls are used up. The line opens again at midnight UTC.",
};

function show(signedIn) {
  $("sign-in").hidden = signedIn;
  $("visit").hidden = !signedIn;
}

function start() {
  show(true);
  connect({
    onState: ({ phoneCode, phoneNumber, closed, calls, voice: chosen }) => {
      showVoice(voice, chosen);
      $("phone-code").textContent = phoneCode;
      $("phone").textContent = phoneNumber ?? "SafeLine";
      const live = calls.some((call) => call.state === "live");
      $("closed").hidden = !closed || live;
      $("closed").textContent = CLOSED[closed] ?? CLOSED.other;
    },
    onRefused: () => {
      $("offline").hidden = true;
      show(false);
    },
  });
}

async function signIn(code) {
  $("open").disabled = true;
  try {
    await post("/sign-in", { code });
    showError("");
    start();
  } catch (error) {
    show(false);
    showError(error.message);
  } finally {
    $("open").disabled = false;
  }
}

$("sign-in").addEventListener("submit", (event) => {
  event.preventDefault();
  void signIn($("access-code").value);
});

// A link may carry the code after a #. That part of an address never reaches a server log.
const linked = decodeURIComponent(location.hash.slice(1));
if (linked) {
  history.replaceState(null, "", location.pathname);
  void signIn(linked);
} else if ((await fetch("/try/api/state")).ok) {
  start();
} else {
  show(false);
}
