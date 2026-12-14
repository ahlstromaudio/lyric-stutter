# Lyric Stutter (prototype)

Pick a sung word, and Lyric Stutter repeats the start of it on a new track, on a rhythmic grid,
so the repeats lead straight into the word on the vocal ("li-li-li-light"). One undo removes it.

![Lyric Stutter on the mock engine](screenshot-mock.png)

## How it works

1. The **transcribed** lyrics of the audio you select in LUNA are listed, line by line, and
   the list follows your selection (**All lyrics** lists the whole session). Click a word, or
   with **Follow selection** on, click the word in LUNA's timeline: the Add On picks the word
   under the selection start. Clicking a word in the list also moves LUNA's playhead to it
   (a loop range you drew stays put).
2. Set it up:
   - **Accelerate** off: **Repeats** (1 to 16) evenly spaced on a **Grid** (1/4 to 1/32,
     triplets included).
   - **Accelerate** on: the repeats start slow and speed up until the word. **Over** is how
     long the roll lasts (1 beat to 4 bars, a bar being 4 beats), **Fastest** the last repeat
     (1/32, 1/64 or 1/128) and **Curve** how it speeds up: *Halving* (each repeat twice as fast
     as the one before, the classic build: 1/2, 1/4, 1/8 ... down to the fastest), *Smooth*
     (1.5x each time, more repeats and a gentler rise) or *Linear* (gaps shrink by equal
     steps). Up to 64 repeats.
   - **Slice**: how much of each repeat's note plays, as a percentage: 50% on a 1/16 grid plays
     half a sixteenth of the word's start, then silence until the next repeat. On an
     accelerating roll each repeat plays that share of its own, shrinking note. Hover the
     value for the lengths in ms.
   - **Nudge start**: moves the slice's start by up to 60 ms, since word timing from
     transcription can be a little loose.
   - **Build-up**: clip gain of the first repeat (down to -36 dB); the repeats rise evenly to
     0 dB at the last one.
   - **Fades**: short fades on every repeat, so the cuts don't click. Shortened automatically
     when the slices get tiny.
   Every slider: **Cmd+click** (Ctrl+click on Windows) or double-click resets it to its
   default, and clicking its number lets you type a value (Enter to set, Esc to cancel).
3. The strip previews the repeats (amber, brighter = louder) against the word (blue).
4. **Create stutter track** makes a track named "Stutter <word>" right under the vocal's
   track (in the same folder), with one clip per repeat.
   That is two undo steps: the track and its clips, then their gains and fades.

No audio is processed. Each repeat is a short clip playing the vocal's own recording from the
word's start, so it is instant, lossless, and the clips stay editable in LUNA. The stutter
track sits beside the vocal, so it picks up its own plugins and sends (route it to the vocal
bus, or drop a filter or delay on it for more character).

When the audio you select in LUNA has no lyrics yet, a highlighted **Transcribe Lyrics** bar
appears. It runs LUNA's own lyric transcription on the selected clips (with progress), and the
words show up once it finishes. The bar goes away when the selected audio has lyrics.

## v0.7

- A short tutorial walks through the window the first time Lyric Stutter opens on a computer.
  The **?** button in the title bar shows it again. "Seen" is kept in LUNA's preferences
  (context `com.connor.lyric-stutter`, key `tutorialSeen`), so it shows once per computer, not
  once per session.

## v0.6

- Clicking a word moves LUNA's playhead to it.

## v0.5

- A **Transcribe Lyrics** button appears when the selected audio has no lyrics yet.

## v0.4

- Cmd+click (or double-click) a slider to reset it; click a slider's number to type a value.

## v0.3

- Build-up, second try: LUNA 3 plays and draws a clip's gain from the clip's own gain control
  (SDK evidence fact 228), and a write to the clip's older `gain` field changes only that field
  (fact 117). v0.2 wrote only the field. Now the control is written (and the field, to match).
- The word list shows only the selected audio's lyrics and follows the selection.
- The stutter track goes right under the vocal's track, in its folder, instead of last.

## v0.2

- Build-up works in LUNA now. LUNA reads some numbers by their JSON type and stored a whole
  number of dB such as -6 as 0 dB (SDK evidence facts 82 and 142), so every repeat played at
  full level. Clip gains now go as float literals (-6.0).
- Slice is a percentage of each repeat's note, not of the word.
- Accelerate asks for a length, fastest note and curve instead of a repeat count.

## v0.1.1: no more frozen LUNA

v0.1 wrote the track, clips, gains and fades in one batch transaction. In real LUNA a batch
holds the session database open until it commits and holds back everything it makes, and LUNA
keeps a batch open even after the page that started it goes away. So when one write stalled
(the "timeout" you saw), the batch never committed and LUNA stayed locked until a force quit.
The fades were also silently skipped, because the new track's playlist can't be read inside a
batch.

Now:
- The batch only does what the SDK has verified on a live LUNA: `newTrack` + `insertClip`.
  Gains and fades are a second, short transaction on the committed clips.
- Each transaction has a 5 s deadline. Past it the Add On stops sending, aborts the
  transaction (LUNA undoes it) and says so, instead of waiting forever.
- The window stops reading from LUNA while it writes, so nothing queues behind the batch.
- If a Create fails, an **Unlock LUNA** button appears. It ends any edit LUNA is still holding
  open (`session.abortTransaction()`), the way to recover without a force quit.
- Regression tests run the mock with `holdBatchPushes: true` (LUNA's batch behavior) and
  check that a stalled step aborts and leaves no transaction open.

## Limits (v0.6)

- Only transcribed lyrics have word timing. Lines typed on the lyric ruler can't be used.
- LUNA doesn't tell an Add On which word you clicked on its lyric ruler, so picking is in the
  window or by timeline selection.
- Placing a word on the timeline assumes the vocal clip has no warp markers (it maps source
  time to ticks linearly). A warped clip may put the stutter slightly off.
- Pitch-rising or tape-speed stutters need real audio processing (bounce, process in the page,
  re-import). Left for a v2.
- Tested only against the SDK's mock LUNA so far. Two things to confirm on a real LUNA:
  that clip gain and batch fades written inside one transaction land on the new clips, and
  the lyric word units (the SDK's evidence says nanoseconds; one line of its quick start says
  seconds). If words land in the wrong place, the units are the first suspect.

Built with `@uaudio/luna-builder-sdk` 3.1.2.

| File | Purpose |
|---|---|
| `manifest.json` | What LUNA reads: id, name, window size, entry page. |
| `index.html` | The page. Loads the vendored SDK bundle, then `logic.js`, then `main.js`. |
| `logic.js` | Word list, placement on the timeline, the stutter plan, and writing it. No DOM. |
| `main.js` | DOM wiring: connect, follow the session and selection, preview, buttons. |
| `vendor/luna.global.js` | The SDK as a script-tag bundle (`globalThis.Luna`). Refreshed by `ua-builder pack`. |
| `tokens.css` | Colors and type from the LUNA UI Kit's list-window pattern. |
| `tests/` | Vitest against `Luna.MockEngine`, plus a demo session for `?engine=mock`. |

```sh
npm install
npm test                  # against the mock engine
npx ua-builder serve      # http://localhost:8790/ ; LUNA must be running to see live data
npx ua-builder probe http://localhost:8790/ --mock tests/mock-fixture.js --screenshot shot.png
npx ua-builder install    # link into LUNA's Add Ons folder; appears in the Add Ons menu
npx ua-builder pack       # .lunaaddon file (a zip) for distribution
```

If `npx ua-builder` fails with "Permission denied", the SDK's `cli.js` lost its executable bit
in transit (zip extractions drop it). Run any command once through node,
`node node_modules/.bin/ua-builder doctor`, and the CLI restores its own bit.

Inside LUNA the page URL carries `?port=`, and `Luna.connect()` uses it. In a plain browser it
falls back to LUNA on `localhost:4718`.
