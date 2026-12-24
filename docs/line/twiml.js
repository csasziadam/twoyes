/**
 * TwiML for the start and the end of a call.
 * Source: https://www.twilio.com/docs/voice/twiml/connect/conversationrelay
 */
import twilio from "./server-only.js";

import {

  phrase,

} from "./locales.js";
import {               OUTBOUND } from "./relay.js";

export function relayUrl(publicUrl        )         {
  return `${publicUrl.replace(/^http/, "ws")}/relay`;
}

/** Where Twilio sends the sound of a call for the second ears. */
export function earsUrl(publicUrl        )         {
  return `${publicUrl.replace(/^http/, "ws")}/ears`;
}

const BACKUP = { transcriptionProvider: "Google", speechModel: "long" };

/** Only a call that the line places itself can compare recognisers, never one that comes in. */
function isTrial(config        , outbound         )          {
  return outbound && config.speechTrial.length > 0;
}

/** Hands a call to our WebSocket. */
export function startTwiml(
  config        ,
  locales         ,
  { isRetry = false, outbound = false, ears = false } = {},
)         {
  const response = new twilio.twiml.VoiceResponse();
  // Goes on during the whole call, so a second start would be one too many.
  if (ears && !isRetry) {
    response.start().stream({ name: "ears", url: earsUrl(config.publicUrl), track: "inbound_track" });
  }
  const connect = response.connect({
    action: `${config.publicUrl}/voice/after${isRetry ? "?retry=1" : ""}`,
    method: "POST",
  });
  // A retry means Twilio refused the settings for language detection or for a trial. The menu
  // needs none of them.
  const detect = config.languageMode === "detect" && !isRetry;
  const trial = isTrial(config, outbound);
  const first = locales.default;

  // Attribute names and values follow Twilio's reference, not the helper library's types,
  // which lag behind it (for example "none|dtmf|speech|any" is typed as a boolean).
  const attributes                         = {
    url: relayUrl(config.publicUrl),
    ttsProvider: "ElevenLabs",
    voice: first.voices[first.voice],
    ttsLanguage: first.code,
    transcriptionProvider: detect ? "Deepgram" : first.transcriptionProvider,
    transcriptionLanguage: detect ? "multi" : first.code,
    speechModel: detect ? config.detectModel : first.speechModel,
    dtmfDetection: "true",
    interruptible: "any",
    interruptSensitivity: "medium",
    ignoreBackchannel: "true",
    echoPromptFiltering: "true",
    reportInputDuringAgentSpeech: "dtmf",
  };
  // Flux has its own turn detection, Twilio's does not apply to it.
  if (!detect && config.turnDetection) attributes.turnDetection = "true";
  // Twilio keeps hints per language. After a change of language the session sends them again.
  // On a trial call only the recognisers that are meant to know the names get them.
  if (!detect && !trial) attributes.hints = [...config.speechHints, ...first.terms].join(",");
  // The speaker events tell us when the caller goes on talking after a pause.
  attributes.events = trial && !isRetry ? "speaker-events config-updated" : "speaker-events";

  const relay = connect.conversationRelay(attributes                              );
  for (const locale of locales.list) {
    relay.language({
      code: locale.code,
      ttsProvider: "ElevenLabs",
      voice: locale.voices[locale.voice],
      // In detect mode the listed languages only serve as hints for Flux.
      ...(detect
        ? {}
        : {
            transcriptionProvider: locale.transcriptionProvider,
            speechModel: locale.speechModel,
          }),
    });
  }
  if (trial && !isRetry) {
    // A recogniser that Twilio accepts but that then fails ends the call (error 64114), unless
    // there is a backup. This one is in Google's list for all of our languages.
    const failover = relay.failover();
    for (const { code } of locales.list) failover.language({ code, ...BACKUP });
  }
  if (outbound) relay.parameter({ name: OUTBOUND, value: "true" });
  return response.toString();
}

/** Twilio itself speaks, in the voice the caller chose if it has one like that. */
function say(
  response               ,
  key           ,
  number                 ,
  locale        ,
  choice        = locale.voice,
)       {
  const voice = locale.sayVoices[choice] ?? locale.sayVoices.female;
  response.say({ language: locale.code, voice }         , phrase(locale, key, number));
}

/** The line takes no more calls for now. Nobody is turned away without the emergency number. */
export function refusedTwiml(locales         , emergencyNumber                 )         {
  const response = new twilio.twiml.VoiceResponse();
  // The caller has not picked a language yet, so they hear all of them.
  for (const locale of locales.list) say(response, "lineFull", emergencyNumber, locale);
  response.hangup();
  return response.toString();
}

/** The last words of a call that a person on duty stopped. */
export function stoppedTwiml(locale        , emergencyNumber                 , voice        )         {
  const response = new twilio.twiml.VoiceResponse();
  say(response, "stopped", emergencyNumber, locale, voice);
  response.hangup();
  return response.toString();
}

/** Twilio's code for an invalid provider, model, voice or language combination. */
const INVALID_PARAMETER = "64101";

/** What Twilio does once the relay session is over. */
export function afterTwiml(config        , locales         , call           )         {
  const { handoff, emergencyNumber } = call;
  const outbound = call.outbound ?? false;
  if (
    call.sessionStatus === "failed" &&
    call.errorCode === INVALID_PARAMETER &&
    (config.languageMode === "detect" || isTrial(config, outbound)) &&
    !call.isRetry &&
    !handoff
  ) {
    return startTwiml(config, locales, { isRetry: true, outbound });
  }

  const locale = locales.byId(handoff?.language || call.language || "") ?? locales.default;
  const voice = handoff?.voice ?? call.voice;
  if (handoff?.reason === "stopped") return stoppedTwiml(locale, emergencyNumber, voice);

  const response = new twilio.twiml.VoiceResponse();
  if (handoff?.reason === "human" && config.dutyPhone) {
    const spoken = new URLSearchParams({ language: locale.id, voice: voice ?? locale.voice });
    const action = `${config.publicUrl}/voice/dialled?${spoken}`;
    const timeLimit = Math.ceil(config.timings.maxCallMs / 1000);
    response.dial({ action, method: "POST", timeout: 25, timeLimit }, config.dutyPhone);
    return response.toString();
  } else if (call.sessionStatus === "failed") {
    say(response, "technical", emergencyNumber, locale, voice);
  }
  response.hangup();
  return response.toString();
}

/** After we tried to connect the caller to the person on duty. */
export function dialledTwiml(
  locales         ,
  languageId        ,
  dialStatus        ,
  emergencyNumber                 ,
  voice        ,
)         {
  const response = new twilio.twiml.VoiceResponse();
  if (dialStatus !== "completed") {
    const locale = locales.byId(languageId) ?? locales.default;
    say(response, "nobodyAnswered", emergencyNumber, locale, voice);
  }
  response.hangup();
  return response.toString();
}
