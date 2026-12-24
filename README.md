# SafeLine

A phone line for people who work abroad. Callers report unsafe housing, unpaid wages, dangerous
transport or an emergency in their own language, by talking. Nothing irreversible happens until a
person on duty says yes, and that person can stop any call with one button.

Built for the Twilio Voice AI Hackathon with Twilio ConversationRelay and Claude on Amazon Bedrock.

**Status:** runs locally against a simulated phone. It has not taken a real call yet.

## What a call is like

1. The caller picks a language with a key or simply starts talking.
2. SafeLine asks what happened and where, one question at a time, and reads the report back.
3. If the caller wants the report sent, SafeLine first says what cannot be undone, then asks for a
   clear yes.
4. The person on duty sees the exact text and approves or rejects it. No answer means no.
5. The caller hears what was decided.

The caller can interrupt at any time, except while hearing the emergency number or what cannot be
undone. Key 0 always asks for a person.

## What the language model does not decide

The model holds the conversation. These parts are plain code in
[`src/session.ts`](src/session.ts) and [`src/brake.ts`](src/brake.ts):

- **Danger.** Word lists are checked before the model sees a sentence. The caller is told at once to
  call 112, or 999 in the UK. The model can also raise the alarm, but it cannot switch it off.
- **Consent.** "Yes, but…", "okay" and "maybe" do not count as yes.
- **Approval.** It needs the caller's yes and a named person, in that order, within two minutes.
- **STOP.** The next word is never sent, open requests are cancelled, and the caller hears one last
  sentence with the emergency number. If the session does not close, the call is cut through
  Twilio's API.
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
| `npm run check` | Type check, tests, and five complete simulated calls |
| `npm start` | Starts the line and the duty console |
| `npm run call` | Calls the running line from a second terminal: you type, it answers |

The local model is a script that follows a fixed path in English and Polish. It shows the flow, not
how well Claude talks.

## Take real calls

1. In the Twilio Console, complete the onboarding for ConversationRelay and get a phone number.
2. Give this server a public `https://` address.
3. Copy `.env.example` to `.env`, set `MODE=live`, `LLM=bedrock` and the values they need.
4. Start with `node --env-file=.env src/main.ts`.
5. Set the number's voice webhook to `https://your-address/voice` (POST).

In live mode every request must carry a valid Twilio signature. The duty console only ever listens
on `127.0.0.1` and has no login, so it belongs on the computer of the person on duty. Do not put it
behind a tunnel.

## Languages

Each language is one file in [`locales/`](locales): fixed sentences, voice, word lists, and how to
address the caller. English and Polish are switched on. Romanian, Hungarian and Dutch are ready to
be switched on with `ENABLED_LANGUAGES`. A native speaker still has to check every file
(`nativeReviewed`).

By default the caller picks a language, because each language then gets a speech model that knows it.
`LANGUAGE_MODE=detect` uses Deepgram Flux to recognise the language instead. Polish, Romanian and
Hungarian need Flux v1.5, and Twilio's documentation does not say yet whether ConversationRelay
accepts that model name. If Twilio refuses it, the call falls back to the menu.

## Limits

- An approved message is written to `data/outbox`. Real delivery is not built yet.
- Reports are plain files on the server, readable only by the user who runs it.
- The word lists for danger will miss things. SafeLine is not an emergency service.
- It gives no legal advice.

## License

[MIT](LICENSE)
