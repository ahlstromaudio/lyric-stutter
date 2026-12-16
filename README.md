# Lyric Stutter (prototype)

Pick a sung word, and Lyric Stutter repeats the start of it on a new track, on a rhythmic grid,
so the repeats lead straight into the word on the vocal ("li-li-li-light"). **Try Another**
swaps it for a new take.

![Lyric Stutter on the mock engine](screenshot-mock.png)

## How it works

1. The **transcribed** lyrics of the audio you select in LUNA are listed, line by line, and
   the list follows your selection (**All lyrics** lists the whole session). Click a word, or
   with **Follow selection** on, click the word in LUNA's timeline: the Add On picks the word
   under the selection start. Clicking a word in the list also moves LUNA's playhead to it
   (a loop range you drew stays put).
2. Set it up:
   - **Accelerate** off: **Repeats** (1 to 16) spaced on a **Grid** (1/4 to 1/32) with a
     **Feel**: *Straight* (even steps), *Dotted* or *Triplet* (on LUNA's own dotted and triplet
     grid lines, which start again at every bar, so a dotted step is cut short at the bar line)
     or *Swing* (long-short pairs, the off-beat at the triplet position). Feel starts as LUNA's
     grid modifier until you pick one.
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
   That is two undo steps: the track and its clips, then their gains and fades. On a warped
   vocal it is one more step per repeat (see v0.8).
5. **Try Another** undoes the last stutter and writes a new take of it: a few more or fewer
   repeats (or the next Accelerate curve), another slice length and build-up, same grid and
   feel. The sliders show the take's settings. It only works while the stutter is the newest
   thing in LUNA's undo history, so it never undoes your own edits.
6. **Undo All** removes the last stutter in one click: its track, clips, gains and fades.

No audio is processed. Each repeat is a short clip playing the vocal's own recording from the
word's start, so it is instant, lossless, and the clips stay editable in LUNA. The stutter
track sits beside the vocal, so it picks up its own plugins and sends (route it to the vocal
bus, or drop a filter or delay on it for more character).

When the audio you select in LUNA has no lyrics yet, a highlighted **Transcribe Lyrics** bar
appears. It runs LUNA's own lyric transcription on the selected clips (with progress), and the
words show up once it finishes. The bar goes away when the selected audio has lyrics.

## v0.9

- **Undo All**: one click removes the last stutter. While it is still the newest edit in
  LUNA's undo history, that is one step back through it (`session.undoTo()`), as Try Another
  does. Once you have edited something else, LUNA's undo can't skip over your edit, so the
  stutter's track is deleted instead (one new undo step) and your edits stay. Off, with the
  reason on hover, when there is nothing to remove. After it, Try Another is off until the next
  stutter.
- The last stutter's record now lives in the session's own storage
  (`com.connor.lyric-stutter.last`, a write LUNA keeps out of the undo history), so each
  session remembers its own stutter across the window closing and LUNA restarting.

## v0.8 (LUNA Builder SDK 3.1.3, LUNA 3.1.3)

- **Feel**: dotted, triplet and swing spacing for even repeats, placed with the SDK's
  `timeline.gridTicks()` on LUNA's own grid lines. Swing is built from the straight grid
  (long-short pairs), because LUNA's `swing` grid modifier spaces lines as triplets do. Feel is
  for even repeats; with Accelerate on it is hidden (Accelerate sets its own spacing).
- **Clean slices on warped vocals**: a word on a warped or time-stretched clip is placed where
  it is heard (through the warp markers), and each repeat is copied from the vocal with
  `seg.copyRange()`, which keeps the clip's gain and time stretch and puts its warp markers back
  in the right places. Unwarped vocals keep the old, faster path (new clips on the recording,
  one undo step). A copy can't run inside a batch transaction, so a warped stutter is one undo
  step per repeat, capped at 48 repeats so Try Another can always reach back in LUNA's
  64-entry undo history. The build-up goes on top of the vocal's own clip gain.
- **Try Another**: undoes the last stutter in one step back through LUNA's undo history
  (`session.undoTo()`), to the entry just before it, then writes a new variation. Off (with the
  reason on hover) once anything else was edited. The last stutter is remembered in LUNA's
  preferences, so Try Another still works after the window is closed and opened again.
- **A window closed mid-edit**: LUNA 3.1.3 unloads a closed Add On window at once, and LUNA
  keeps a batch transaction open after its page is gone. Each batch is noted in LUNA's
  preferences (`openEdit`) while open; when the window opens again and finds one, it ends it
  with `session.abortTransaction()`. A "Keep this window open" note shows while writing.
- Clip gain stays on the clip's gain control inside the second transaction rather than SDK
  3.1.3's `clip.gain.set()`: that call is one undo step per clip, moves the selection, and
  waits for LUNA to answer, so it can't run inside a batch.
- Manifest: `sdk_version` and `min_luna_version` 3.1.3 (undo history needs it); the unused
  `engines` field is gone. `unload_on_close` stays `true`: nothing here needs to keep running
  while closed, and every edit is either finished, recovered on reopen, or undone by LUNA.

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

## Limits

- Only transcribed lyrics have word timing. Lines typed on the lyric ruler can't be used.
- LUNA doesn't tell an Add On which word you clicked on its lyric ruler, so picking is in the
  window or by timeline selection.
- A warped vocal whose tempo differs between the word and the stutter's place is copied
  exactly only where the tempo is the same (an SDK `copyRange` limit).
- Pitch-rising or tape-speed stutters need real audio processing (bounce, process in the page,
  re-import). Left for a v2.
- Tested only against the SDK's mock LUNA so far (`npm test`: 44 tests). Two things to confirm on a real LUNA:
  that clip gain and batch fades written inside one transaction land on the new clips, and
  the lyric word units (the SDK's evidence says nanoseconds; one line of its quick start says
  seconds). If words land in the wrong place, the units are the first suspect.

Built with `@uaudio/luna-builder-sdk` 3.1.3.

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
