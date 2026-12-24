# Design D4, phase 4: voice with local Whisper

Follows [phase 3, any chat journals by itself](design-d4-journal.md). **Built:** voice input that works in the desktop app. Speech is turned into text by Whisper on the PC llacer runs on, and the audio goes nowhere else. Server: `src/server/voice.ts`, `/api/voice…`. Page: `web/src/speech.ts` (which one listens), `pcListener.ts` (turns, pauses, words as they come), `mic.ts`, `VoiceMode.tsx`, `VoiceSettings.tsx`.

**Why:** the app's window (Electron) has `SpeechRecognition` in name only, with no service behind it, so voice mode opened and then failed.

**Overrides**
- **0025, silence confirms a save:** gone, with its countdown, ring and answer words. A spoken turn is saved at once.
- **0025, the echo check** (`fromUser`, `dropEcho`): Whisper mishears llacer's own voice in ways a word-for-word check takes for the user, so it now also matches misheard words and stretches of letters. While llacer talks, one or two unknown words don't interrupt it unless they're words for that ("stop", "wait", "no", "never mind"). What was heard is checked once more before it's sent.
- **0033, voice mode over Explore:** a call starts in the Assistant's pane, in the composer's place, and can go full screen and back. It doesn't go to Explore any more, but Explore still follows what llacer mentions when it's open. The floating card is only for a pane hidden mid-call. A phone is full screen, as before.
- **0033, a tap on the orb:** dictates into the composer, to read over and send. It used to send by itself. Holding it, or the header's button, is voice mode.

**The engine: whisper.cpp's own `whisper-server`, as a separate program**
- Downloaded from the project's GitHub release: 9.2 MB, MIT, CPU only, no npm package and nothing to build. The installer doesn't grow, and `npm ci` on Linux doesn't change. A crash in it can't take llacer down.
- **Not in-process:** transformers.js with onnxruntime-node (308 MB unpacked, in every install), sherpa-onnx (25 MB of prebuilt binaries for Windows, its own model format), and the community's Node bindings for whisper.cpp (one maintainer each, prebuilt binaries we can't check against the project's).
- **Pinned to build b5907.** Version 1.9.6 has no Windows files of its own and names this build as its.
- **The program and models are checked by SHA-256** before they're used, and only the files it needs are unpacked.
- **It answers on 127.0.0.1 only,** on a random port, at a path with a random secret: whisper-server has no sign-in and allows any web page to call it. It gets none of llacer's environment. It starts with the first use and stops after 10 idle minutes. If llacer is killed outright, it can be left running until it's ended or the PC restarts.

**The models** (quantized to 5 bits, from the project's Hugging Face pages; kept in the app folder's `voice/`, never the vault)

| | Download | A 9 s sentence, i9-13900K | Its 4 efficiency cores only |
|---|---|---|---|
| **English** (`base.en`, the default) | 60 MB | 0.2 s | 0.5 s |
| English, larger (`small.en`) | 190 MB | 0.7 s | 2.3 s |
| Any language (`small`) | 190 MB | not measured | not measured |

- The default is small because it's asked again every 0.6 s while someone talks. The larger one got nothing right in our samples that it didn't. The efficiency cores stand in for an ordinary laptop; no laptop was tried.
- Nothing downloads by itself. The first use of the microphone opens Settings → Voice, which shows size and source. Only the PC itself can download, choose or delete.

**How it listens**
- **Whisper takes a stretch of sound, not a stream.** The page notices speech by loudness and sends the stretch so far every 0.6 s, so words show about 0.7 s behind. At a 0.35 s pause it asks once more, so the answer is ready when the turn ends: 1.2 s of silence in voice mode, 2 s when dictating. Long talk is settled in pieces of up to 25 s.
- **Silence and noise:** Whisper invents words for them ("Thanks for watching!"), so its server first runs a voice detector (Silero, 0.9 MB, downloaded with the first model).
- **The audio** is posted as raw samples (at most 32 s), held in memory and never written anywhere. A request the page gives up on stops Whisper too.
- **The microphone** stays on between turns of a call and goes off when it's muted or ended, or dictation is done.

**Which one listens**
- The desktop app, and browsers with no speech recognition: the PC. Other browsers, **phones too, keep their own recognition**, unless "Transcribe on the PC" is turned on for that browser. Then the audio goes over llacer's own connection to the PC.
- When the PC was asked for and can't, voice says so. It never falls back to the browser's service, which may be a company's servers.

**Echo, measured.** Two sets of six made-up replies in a synthetic voice, cut into about 190 pieces per condition and played back through the recognizer. The first set was used to tune the check, the second only to test it.

| Taken for the user | Tuned on | Not tuned on |
|---|---|---|
| Clean | 5% | 1% |
| Quiet, with room echo | 12% | 4% |
| Quiet, with loud noise | 34% | 16% |

All 16 made-up interruptions got through on their own; right after llacer's own voice, 3 of 64 were dropped. In loud noise, 8 of 69 longer pieces of echo would even have been sent as the user's (2 of 69 in the quiet room, none clean). A false interruption makes llacer pause for a second or two and carry on. The microphone also asks for echo cancellation of everything the PC plays, which this app's Chromium accepts; how much that takes out couldn't be measured without speakers and a microphone.

**Also fixed:** the desktop app's permission check compared Electron's `http://localhost:4823/` with an address without the slash, so it never matched.

**Known limits**
- **Windows x64 only.** Elsewhere Settings → Voice says so and browsers keep their own recognition.
- **It needs Microsoft's Visual C++ runtime,** which most PCs have. Without it, setup says so and links to it.
- **Names are misheard** ("Maya Ortiz" came out as "my agortese" with every model). The prompt tells Claude to expect it. Giving Whisper the vault's names as a hint is the next thing to try.
- **Interrupting takes about 1.5 s,** as it waits for words.
