/**
 * Which speech recognition listens to the caller: a provider and one of its models.
 * Twilio offers two providers and leaves the list of models to them. Sources, read in December 2026:
 * https://www.twilio.com/docs/voice/conversationrelay/conversationrelay-noun
 * https://docs.cloud.google.com/speech-to-text/v2/docs/speech-to-text-supported-languages
 * https://developers.deepgram.com/docs/models-languages-overview
 */

export const PROVIDERS = ["Deepgram", "Google"]         ;

/** One entry of SPEECH_TRIAL. */

/** On a trial call this key lets the next recogniser listen. No language can have it as its own. */
export const RECOGNISER_KEY = "8";

const MODELS                           = {
  Deepgram: /^(nova-\d|flux)/,
  Google: /^(long|short|telephony|telephony_short|chirp_3)$/,
};

/** Languages Deepgram Flux v1.0 understands. Version 1.5 adds Polish, Romanian and Hungarian. */
const FLUX_V1 = ["en", "es", "fr", "de", "hi", "ru", "pt", "ja", "it", "nl"];
/** Languages of Google's telephone models. Twilio takes `telephony` if Google gets no model. */
const GOOGLE_TELEPHONY = ["de", "en", "es", "fr", "hi", "it", "ja", "ko", "nl", "pt"];

/**
 * What is wrong with this pair for a language such as "pl". At the start of a call Twilio answers
 * a pair that does not fit with error 64101, and the caller never reaches us.
 */
export function pairProblem(
  provider        ,
  model        ,
  languages                   ,
)                     {
  const models = MODELS[provider            ];
  if (!models) return `the provider must be ${PROVIDERS.join(" or ")}, not "${provider}"`;
  if (!models.test(model)) return `${provider} has no model "${model}"`;
  let known                               ;
  if (model.startsWith("flux") && !model.endsWith("v1.5")) known = FLUX_V1;
  if (model.startsWith("telephony")) known = GOOGLE_TELEPHONY;
  const missing = languages.filter((language) => known && !known.includes(language));
  if (missing.length > 0) return `${provider} ${model} does not understand ${missing.join(", ")}`;
  return undefined;
}

/** Reads "Deepgram/nova-3-general+names". */
export function parseRecogniser(text        )             {
  const [, provider, model, names] = /^(\w+)\/([\w.-]+)(\+names)?$/.exec(text) ?? [];
  const known = PROVIDERS.find((p) => p === provider);
  if (!known || !model) {
    throw new Error(`"${text}" is not a recogniser. Write it like Deepgram/nova-3-general+names`);
  }
  return { provider: known, model, names: names !== undefined };
}
