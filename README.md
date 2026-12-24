# TwoYes

A phone line for people who work abroad. Callers report unsafe housing, unpaid wages, dangerous
transport or an emergency in their own language, by talking. Nothing irreversible happens until a
person on duty says yes, and that person can stop any call with one button.

Built for the Twilio Voice AI Hackathon with Twilio ConversationRelay and Claude on Amazon Bedrock.

By **Adam Csaszi** · [Try it in your browser](https://csasziadam.github.io/twoyes/) ·
[What the real calls showed](FINDINGS.md) · [MIT license](LICENSE)

**Status:** a prototype, and there is no number to call. On December 24, 2026 it held four real phone
calls in English, Polish, Hungarian and Dutch, all of them with its developer. In the fourth one the
first real text message was approved and delivered. What changed after that call has only run in the
simulator so far; [FINDINGS.md](FINDINGS.md) says which parts.

I built this on my own, with Claude Code, and paid for the calls myself. Testing and correcting four
languages takes more calls, time and money than I can give it for free, so I am publishing it as it is,
with its gaps named. It can be built into something serious, but not without an investor or a partner.

TwoYes is not an emergency service. In danger, call 112, or 999 in the UK.

Until December 24, 2026 this project was called SafeLine, and older commits still say so.

## What a call is like

1. TwoYes says that it is an AI. The caller picks a language with a key, and hears it again in that
   language, or simply starts talking.
2. TwoYes asks what happened and where, one question at a time, and reads the report back.
3. If the caller wants the report sent, TwoYes first says what cannot be undone, then asks for a
   clear yes.
4. The person on duty sees the exact text and approves or rejects it. No answer means no.
5. The caller hears what was decided.

The caller can interrupt at any time, except while hearing the emergency number or what cannot be
undone. Key 0 always asks for a person.

Whether a female or a male voice answers is chosen in the browser: for each language on the duty
console, and for a running call with one click. The caller is never bothered with it.

If the caller pauses in the middle of a sentence, TwoYes waits for the rest before it answers. What
they say while their report is being saved is answered right after, and the report is saved once.

TwoYes only answers. It never calls anyone, except to connect a caller who asks for a person to
the number in `DUTY_PHONE`, and for [a first test](#let-the-line-call-you) with your own phone.

## How it is put together

```mermaid
flowchart LR
  caller([Caller's phone]) <--> twilio[Twilio ConversationRelay<br/>speech to text, text to speech]
  twilio -.->|the caller's sound, optional| ears[ElevenLabs Scribe<br/>second ears]
  ears -.->|better words, if in time| session
  twilio <-->|WebSocket, signed| session[Call session<br/>language, danger, consent, STOP]
  session <-->|streamed words, tools| claude[Claude on Amazon Bedrock<br/>a second model as backup]
  session -->|asks for approval| brake[Brake]
  duty([Person on duty]) <--> brake
  duty -->|STOP| session
  brake -->|only after two yeses| out[Text message or e-mail]
  brake --> log[(Decision log)]
```

It is one Node.js program without a framework or a database. Everything is in [`src`](src). The
website is in [`docs`](docs). It runs the same session, brake and word lists in the visitor's browser, with
recorded ElevenLabs voices and a script instead of Claude. After a change in `src` or `locales`, run
`npm run site`. A changed sentence also needs a new recording. Tests fail if either was forgotten.

## What the language model does not decide

The model holds the conversation. These parts are plain code in
[`src/session.ts`](src/session.ts) and [`src/brake.ts`](src/brake.ts):

- **Danger.** Word lists are checked before the model sees a sentence. The caller is told at once to
  call 112, or 999 in the UK. The model can also raise the alarm, but it cannot switch it off.
- **Consent.** "Yes, but…", "okay" and "maybe" do not count as yes.
- **Approval.** It needs the caller's yes and a named person, in that order, within two minutes.
- **The name.** The caller hears whether their name will be in a report. If not, it is taken out of
  the text, even if the model wrote it there.
- **STOP.** No further word is sent, open requests are cancelled, and new instructions through
  Twilio's API silence the voice in the middle of a word. The caller hears one last sentence with the
  emergency number. If the call is still in the session after four seconds, it is cut.
- **The log.** Every decision is one line in `data/decisions.jsonl`. If an approval cannot be
  logged, nothing is sent. The log holds no names, full phone numbers or spoken words.

## Try it on your computer

You need Node.js 22.18 or newer. No accounts, no cost, no real calls.

```bash
npm install
npm run demo
```

Open <http://127.0.0.1:8081>. Simulated calls come in one after another and you are the person on
duty.

| Command | What it does |
| --- | --- |
| `npm run check` | Type check, tests, and fifteen complete simulated calls |
| `npm start` | Starts the line and the duty console |
| `npm run call` | Calls the running line from a second terminal: you type, it answers |

The local model is a script that follows a fixed path in English, Polish, Hungarian and Dutch. It
shows the flow, not how well Claude talks.

## Take real calls

1. In the Twilio Console, complete the onboarding for ConversationRelay and get a phone number.
2. Give this server a public `https://` address.
3. Copy `.env.example` to `.env`, set `MODE=live`, `LLM=bedrock` and the values they need.
4. Start with `node --env-file=.env src/main.ts`.
5. Set the number's voice webhook to `https://your-address/voice` (POST).

In live mode every request must carry a valid Twilio signature. The duty console only ever listens
on `127.0.0.1` and has no login, so it belongs on the computer of the person on duty. Do not put it
behind a tunnel.

### Run it in a container

```sh
docker build -t twoyes .
docker run --env-file .env -p 8080:8080 -v twoyes-data:/data twoyes
```

Everything that has to survive a restart is in `/data`. Run exactly one copy: calls are kept in
memory. The duty console cannot be reached from outside the container, so visitors use the
[test page](#let-others-try-it).

Some hosts cut every connection after a few minutes, which would end a call in the middle of a
sentence. Find out before you move in, without a call or a key: start the image with
`node deploy/connection.ts serve` instead, then run
`node deploy/connection.ts wss://your-address 11` on your own computer.

### Send approved messages

An approved message is always kept in `data/outbox`. In live mode it also goes out, if the line knows
how. What is not set is not offered to a caller, so the line never says "sent" about something that
stayed here.

| Setting | What it does |
| --- | --- |
| `SMS_FROM` | A number of your Twilio account. Callers can get a summary as a text message. |
| `EMAIL_FROM`, `AUTHORITY_EMAIL` | Reports go to the labour inspectorate's address through Twilio Email. |
| `EMAIL_FROM`, `EMPLOYER_EMAIL` | The same for the employer, for a line that serves only one. |

The person on duty sees the text and the address before they decide. Each message is handed over
once and never again by itself. "Sent" means that Twilio accepted it, not that somebody has read it.
Twilio Email needs an authenticated sender domain. Unlike text messages, e-mail has not been tried
with a real account yet.

### Let the line call you

For a first test with a real phone you do not have to touch the settings of a number. Set `CALL_FROM`
to a number of your Twilio account and `CALL_TO` to your own phone, then:

```sh
npm run callme              # checks the account, the numbers and the address, and calls nobody
npm run callme -- --call    # the same, and after Enter one real call, which costs money
```

It places one call and never tries again. Afterwards it shows how long the caller waited for each
answer, how fast the voice stopped when they talked over it, and how long STOP took. For this it
writes the times and the words of the call to `data/measured`. Delete that folder when you are done.

### Second ears

ConversationRelay can listen with Google or Deepgram. In our fourth call that was not enough: in
Hungarian it got ordinary words and the names of towns and companies wrong. With
`ELEVENLABS_API_KEY` set, Twilio Media Streams also sends the caller's sound to ElevenLabs Scribe,
and the line answers to those words instead.

- Twilio still decides when the caller has finished. If Scribe's words are not there
  `EARS_WAIT_MS` later (0.7 seconds), or Scribe fails, Twilio's words count and the call goes on.
- Danger, a wish for a person, and a clear yes or no to a question about sending do not wait.
- Scribe gets the names in `SPEECH_HINTS` and the `terms` of the language, for example "payslip".
- The connection ends with the session, so a talk with a person after a transfer is not heard.
- The caller's voice then goes to one more company. Tell callers, and check its contract first.

This has only been tried against a stand-in on the same computer. Whether Twilio runs both side by
side on a real call, and how much better the words are, is still open. `npm run callme` writes down
both versions of every sentence.

### Compare speech recognition

Whether a town or an employer is understood depends on the language and on the recogniser. To
compare several in one call, list them in `SPEECH_TRIAL`:

```sh
SPEECH_TRIAL=Google/long,Deepgram/nova-3-general+names
```

Then let the line call you. Key 8 switches to the next one, and the voice says its number and
provider. If Twilio refuses it, the voice says "error" and the one before goes on listening. `+names`
means that it gets the names from `SPEECH_HINTS`. After the call, each answer shows who understood it.

This works only on calls that the line places itself, never for somebody who calls in. The start of
such a call also names a backup, because a recogniser that breaks down would otherwise end it.

To keep the best one, put it into the language's file as `transcriptionProvider` and `speechModel`.
A pair that is known not to understand the language is refused at the start.

### Let others try it

Without somebody on duty every request is refused after two minutes, so a visitor would never see an
approval or STOP. Set `TEST_PAGE_CODE` to open a page at `https://your-address/try` where an invited
visitor is on duty for their own calls:

1. The visitor enters the access code and gets a personal six-digit phone code.
2. They call the line and press `*` and those six digits.
3. The call appears on their page. They approve, reject or press STOP.

A visitor sees no call but their own. What they approve goes to `data/test-outbox` and is never
delivered. The link `/try#your-access-code` fills in the access code by itself.

### Keep the cost under control

A public phone number can be abused, and every minute costs money. TwoYes limits calls at the same
time, calls per number, and calls, minutes and model requests per day, and it ends calls that take too
long. [`.env.example`](.env.example) lists the settings. A caller over a limit hears the emergency
number in every language before the line closes. Visitors' test calls do not count against their
number. If usage cannot be written to disk, no call is taken.

These limits are only as good as this server. Set up the outer fence at Twilio as well:

- a subaccount for this line only, with its own credentials;
- a [usage trigger](https://www.twilio.com/docs/usage/api/usage-trigger) on its cost, with a callback
  that suspends the subaccount;
- voice geographic permissions that allow no country but the one of `DUTY_PHONE`.

Set a budget for the model provider too.

### When the model is slow

Set `BEDROCK_BACKUP_MODEL_ID`, and a second model answers whenever the first one fails or has not
begun after three seconds. The first one then rests for a minute, so that the next answers come at
once. An answer that has already begun is never started again.

## Languages

Each language is one file in [`locales/`](locales): fixed sentences, a female and a male voice, word
lists, words the recognition should expect, and how to address the caller. English, Polish, Hungarian
and Dutch are switched on. Romanian is ready to be switched on with `ENABLED_LANGUAGES`. The sentences
in these files have not had a native check yet (`nativeReviewed`).

By default the caller picks a language, because each language then gets a speech model that knows it.
`LANGUAGE_MODE=detect` uses Deepgram Flux to recognise the language instead. Polish, Romanian and
Hungarian need Flux v1.5, and Twilio's documentation does not say yet whether ConversationRelay
accepts that model name. If Twilio refuses it, the call falls back to the menu.

## Limits

- If Twilio does not answer within ten seconds, the line says that nothing was sent. In rare cases
  the message may still have gone out.
- Reports are plain files on the server, readable only by the user who runs it.
- The word lists for danger will miss things. TwoYes is not an emergency service.
- The daily limits protect the budget, not the caller: when strangers use them up, the line is closed
  for everyone until midnight UTC.
- It gives no legal advice.

## Author and license

Made by Adam Csaszi. [MIT](LICENSE): you may use, change and share it.
