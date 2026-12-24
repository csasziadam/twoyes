# What the real calls showed

On December 24, 2026 TwoYes, then still called SafeLine, held four real phone calls through Twilio
ConversationRelay, all with its developer, on a Polish mobile number. Each of them changed the code. These
are the things that a simulator had not shown us, for anyone who builds something similar.

**How far to trust this:** one phone, one speaker, one day, and most sentences were said once. The times
come from our own server's log of every message. We describe what we saw, not how Twilio works inside,
and settings may behave differently for you. There is no fifth call planned: each one costs money, and this
project has no budget.

| Call | Length | Languages |
| --- | --- | --- |
| 1 | 191 s | English, Polish |
| 2 | 226 s | English, Polish |
| 3 | 155 s | Polish |
| 4 | 323 s | Hungarian, Polish, Dutch |

## The most important one: it did not say that it is an AI

**Seen in all four calls.** The line introduced itself as "an automated assistant". It never used the word
AI. It also said this only once, in English. A caller who then chose Polish, Hungarian or Dutch did not hear
it in their own language at all. The model was told to say what it is only if somebody asked.

**What we do now.** The greeting says "You are speaking with an AI assistant." When the caller chooses a
language, the line says it again in that language, and this sentence cannot be talked over. The model is told
that it is an AI and must never claim or imply that it is human. A test fails if one of the five languages
leaves it out.

**Not proven yet:** this has only run in tests and in the simulator. We have not heard on a phone how each
voice pronounces "AI". A caller who talks over the greeting and never chooses a language can still miss it.
With automatic language detection, which is off unless you turn it on, the second sentence is missing.

## 1. After `end`, the voice went on talking

**Seen in call 2.** Our STOP button sent the `end` message while the voice was in the middle of an
answer. The call lasted another 4.6 seconds, and the caller kept hearing the answer. The closing
sentence with the emergency number was never heard.

By then the whole answer had already been sent as text, and it was read out before the session closed.
Sending no more words is therefore not enough to make a voice stop.

**What we do now.** STOP updates the running call through Twilio's REST API with new TwiML: one closing
sentence, then hang up. `end` is still sent as well.

| | Session closed after STOP | Closing sentence |
| --- | --- | --- |
| Call 2, `end` only | 4.6 s, with the call | not heard |
| Call 3, new instructions | 0.63 s | heard |
| Call 4, new instructions | 0.65 s | not checked separately |

Code: `#interrupt` in [`src/session.ts`](src/session.ts) and [`src/control.ts`](src/control.ts).

## 2. A sentence sent during a language switch was lost

**Seen in call 4.** The caller was still making a sound when they pressed the key for Dutch. We sent the
`language` message and, right after it, a Dutch confirmation. 137 milliseconds later an `interrupt`
arrived with `durationUntilInterruptMs: 0`: not one word of the confirmation had been played.

Both sides then waited for each other. The caller heard nothing for about 12 seconds, until they said
"Hallo?" and got an answer.

**What we do now.** The confirmation is short and sent with `interruptible: false`. If a noise cuts the
line off and no words follow, it says after 1.2 seconds that it is listening.

**Not proven yet:** this fix has only run in the simulator.

## 3. Hungarian and Dutch were hard for `nova-3-general`

**Seen in call 4**, with Deepgram `nova-3-general` and a list of Dutch town names as hints:

| Said | Transcript |
| --- | --- |
| fizetést ("wages") | függezést |
| Venlóban ("in Venlo") | Velonban |
| Packing (part of a company name) | Tacking, Peking |
| SMS-ben ("by text message") | esetbenségben |

The wrong town and company name went into the text message that was sent. The caller had heard them read
back, and a person had approved them. A human check does not repair a bad transcript if the human cannot
know what was meant.

Dutch was not reliable either, in the same call:

| Said | Transcript |
| --- | --- |
| van de ladder gevallen ("fallen off the ladder") | van de lader gevallen |
| Kunt u een ambulance bellen? ("Can you call an ambulance?") | Kunt u in ambulance bellen? |

The alarm still went off, because "does not move" was understood.

In Polish the same model did better once it had the list:

| Recogniser | Said | Transcript |
| --- | --- | --- |
| `nova-3-general`, no hints | To magazyn w Venlo. | To magazyn Wero. |
| Google `long` | To magazyn w Venlo. | to magazyn be Venlo |
| `nova-3-general`, with hints | Mieszkam w Tilburgu. | correct, in two parts |
| `nova-3-general`, with hints | Firma nazywa się Northfield Packing. | correct |

"Venlo" itself was not said in Polish with the hints on, so this is not a fair comparison.

**What we do now.** The hints also hold everyday words of the trade, such as "payslip", in each language.
A second recogniser can listen along through Twilio Media Streams, see
[Second ears](README.md#second-ears).

**Not proven yet:** the second recogniser has only run against a stand-in on our own computer. We do not
know whether both run side by side on a real call, or how much better the words are.

## 4. Everything else that went wrong

- **The name went into the report**, although the caller was told that it would not (call 1). The code now
  takes it out. In call 2 it stayed out.
- **It "repaired" names.** "Vello" became a different Dutch town, and a warehouse became an agency (call 2).
  The model may no longer swap a name it heard. In call 4 names went in as heard, mistakes included.
- **Our simulated phone was too kind.** It went silent at once after `end`. The real one did not, so our tests
  had passed (call 2). It now behaves like the real one.
- **It talked into pauses.** One sentence in three pieces got three answers, and a question got none (call 3).
  The line now watches `clientSpeaking` and waits. In call 4 it waited.
- **In Polish it spoke to the caller as a man**, and about itself as a woman (call 3). It got new instructions
  with examples, and a reminder after a slip. In call 4 it did not happen again.
- **It asked too often.** The same names took up to four rounds, and asking for the spelling did not help
  (call 4). It now asks once for each name. Not tried with a real model yet.
- **It kept the old question after a change of language** (call 4). It now asks "What happened?" in the new
  language. This has only run in the simulator.
- **An English word turned up in a Hungarian sentence** (call 4). The model may only use words of the language
  it speaks. Not tried with a real model yet.
- **It said that it was connecting the caller to the emergency number**, which it cannot do, and called a
  report confidential (text conversation). It is now told what the line cannot do and who can read a report.
  In six more conversations it did not happen again.
- **Three seconds of silence while a report was saved** (text conversation). It now says "one moment" at once.
- **The website did not sound like the phone line.** It used the browser's own machine voice. It now plays
  recordings of ElevenLabs voices, and the phone line is set to the same voices. Not tried on a real call yet.
- **It did not ask for the country.** A caller could name a town, and the line saved the report without the
  country. It now asks once, on the phone and on the website, and does not save a report before that. Danger
  does not wait for it. Not tried on a real call yet.

Two things are **not solved**:

- **Word lists do not catch every danger.** The Polish list missed "he locked us in". Longer lists were not
  enough: of 160 new sentences about danger, in English, Polish, Hungarian and Dutch, they caught 48. The lists
  now hold patterns, such as "locked ~ us|me ~ in", and harmless phrases, such as "fire drill". Before we had
  looked at those sentences, the new lists caught 128 of the 160. Of 160 harmless sentences, 3 set off a false
  alarm. We then added what was missed. An AI wrote these sentences, and no native speaker has checked them.
  The model still has to notice the rest.
- **It does not recognise voicemail.** One more test call was not picked up, and the line talked for 51
  seconds, probably to voicemail. This only matters when the line calls out, which it does for tests.

**Speed.** In call 4 the first word usually left our server 0.9 to 1.1 seconds after the transcript
arrived, and 1.9 to 2.1 seconds after a language switch or at the start.

## 5. Not from these calls: ElevenLabs' own pages

TwoYes speaks with ElevenLabs voices. These three things did not happen in TwoYes. The developer met them
earlier on ElevenLabs' own pages, and they may help people who build voice agents.

- **Crackling, December 15, 2026.** On the public test page of an agent, opened on a phone, the voice
  crackled so much that nothing could be understood, in two short conversations. Two days later, on a
  computer, the sound was clean. Reported the same day through the feedback form, which says that it does not
  send answers.
- **Their interview agent, November 24, 2026.** The developer took a voice interview with an AI agent for a job at
  ElevenLabs. The invitation said that the agent was still in testing and that feedback was welcome. What happened:
  - It did not say clearly at the start that it is an AI.
  - An incoming video call interrupted the session. After that the replies came later and later, the two sides were
    out of step, and the agent did not recover, even when asked.
  - The interview did not touch on the main requirements in the job posting.
  - When it was time for the candidate's questions, the agent could not answer them, said it would pass them on, and
    ended the call while there were still more.
  - Call-centre sounds played in the background (voices, typing). They can feel like other people are listening.
  - Both emails about the interview came from no-reply addresses, so there was no address for the feedback.

  What would have helped: saying clearly at the start that it is an AI and that the transcript goes to a human
  recruiter; using the CV, to check who is speaking and to ask better questions; collecting all questions before
  closing, and explaining the next steps; a choice of a male or female voice; switching between English and Polish,
  because the job needs both.

  All of this went to ElevenLabs support by email the same day. Two minutes later an AI agent answered that support
  could not forward it to the recruiting team. A shorter list, sent on December 7, had no answer by December 24.
- **Their support assistant, December 7, 2026.** After a typed request, the spoken reply came with a noticeable
  delay. Reported the same day. An AI agent answered within minutes with a list of possible causes.

**How far to trust this:** one person, one try each, no logs from the other side.
