// Stands in for node:* and Twilio's library in the browser. See site/build.ts.

export function setTimeout(ms, value, { signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve(value);
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export function randomInt(max) {
  return Math.floor(Math.random() * max);
}

const never = () => {
  throw new Error("Only a server can do this");
};
export const join = never;
export const existsSync = never;
export const mkdirSync = never;
export const readFileSync = never;
export const readdirSync = never;
export const renameSync = never;
export const writeFileSync = never;
export const appendFileSync = never;
export const createHash = never;
export const randomBytes = never;
export const timingSafeEqual = never;

/** The instructions for a stopped call. In the browser the page says the last sentence itself. */
class VoiceResponse {
  say() {}
  hangup() {}
}
export default { twiml: { VoiceResponse } };
