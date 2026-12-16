// Lyric Stutter: logic that does not touch the DOM, so tests can exercise it against Luna.MockEngine.
//
// The idea: pick a sung word from LUNA's transcribed lyrics, take the first part of it, and repeat
// that slice on a new track on a rhythmic grid so the repeats lead straight into the word on the
// vocal track ("h-h-h-hello"). No audio is processed: every repeat is a short clip that plays the
// same source file as the vocal, from the word's start. The track and clips are one undo step,
// the gains and fades a second (see create()). On a warped vocal each repeat is instead a copy
// of the vocal made by LUNA (copySlices), which keeps its time stretch. Try Another undoes a
// stutter through LUNA's undo history and writes a variation (build, undoLast, variation).
//
// Units: transcribed lyrics are nanoseconds into their source file (word offsets are from the
// line's start); the timeline is ticks. A word reaches the timeline through the clip that plays
// that part of the source.

const NS = 1e9;

/** How long a write may take before it is cancelled and undone, so LUNA is never left locked. */
const DEADLINE_MS = 5000;

/** Grid choices, as fractions of a whole note, and the LUNA grid value each is (timeline.gridTicks). */
const GRIDS = {
  '1/4': 1 / 4,
  '1/8': 1 / 8,
  '1/16': 1 / 16,
  '1/32': 1 / 32,
};
const GRID_VALUES = { '1/4': '1_4', '1/8': '1_8', '1/16': '1_16', '1/32': '1_32' };

/**
 * Feel: how evenly spaced repeats sit on LUNA's grid (SDK 3.1.3, `timeline.gridTicks`).
 * Straight: equal steps back from the word. Dotted and triplet: LUNA's dotted and triplet grid
 * lines, which start again at every bar as LUNA's grid does (so a dotted step is cut short at
 * the bar line). Swing: long-short pairs, the off-beat moved to the triplet position (2/3 of
 * the pair). LUNA's own 'swing' grid modifier spaces lines as triplets do, so swing is built
 * from the straight grid here. Each value is the LUNA grid modifier the feel follows.
 */
const FEELS = { straight: 'normal', dotted: 'dotted', triplet: 'triplet', swing: 'swing' };

/** The Feel for LUNA's current grid modifier (`context.gridModifier`). */
const FEEL_FOR_MODIFIER = { normal: 'straight', dotted: 'dotted', triplet: 'triplet', swing: 'swing' };

/** Copies of a warped clip are one undo step each; keep a stutter well inside LUNA's 64-entry undo history. */
const MAX_WARPED_REPEATS = 48;

/** Accelerate: how long the roll lasts, as fractions of a whole note (a 4/4 bar). */
const SPANS = { '1 beat': 1 / 4, '2 beats': 1 / 2, '1 bar': 1, '2 bars': 2, '4 bars': 4 };

/** Accelerate: the fastest repeat, the one right before the word. */
const FASTEST = { '1/32': 1 / 32, '1/64': 1 / 64, '1/128': 1 / 128 };

/**
 * Accelerate curves: the gap before the word is the fastest note, and going back each gap grows
 * by this rule (j = 1, 2, ...). Halving: every repeat is twice as fast as the one before (the
 * last two are both the fastest note, so a power-of-two span lands exactly on the grid). Smooth:
 * 1.5x, a gentler build with more repeats. Linear: gaps shrink by equal steps.
 */
const CURVES = {
  halving: (j) => (j === 0 ? 1 : 2 ** (j - 1)),
  smooth: (j) => 1.5 ** j,
  linear: (j) => j + 1,
};

const MAX_REPEATS = 64;

const DEFAULTS = {
  repeats: 4, // stutters before the word (Accelerate off)
  grid: '1/16', // spacing (Accelerate off)
  feel: 'straight', // straight, dotted, triplet or swing (Accelerate off)
  slicePercent: 75, // how much of each repeat's grid step plays, from the word's start
  nudgeMs: 0, // moves the slice's start in the source (word timing can be loose)
  rampDb: -18, // gain of the first repeat; repeats rise evenly to 0 dB at the last one
  accelerate: false, // repeats speed up into the word
  span: '1 bar', // Accelerate: how long the roll lasts
  fastest: '1/64', // Accelerate: the last, fastest repeat
  curve: 'halving', // Accelerate: how the repeats speed up
  fadeMs: 3, // fade in and out of each repeat, so the cuts don't click (shortened for tiny slices)
};

const AddOnLogic = {
  GRIDS,
  GRID_VALUES,
  FEELS,
  FEEL_FOR_MODIFIER,
  MAX_WARPED_REPEATS,
  SPANS,
  FASTEST,
  CURVES,
  MAX_REPEATS,
  DEFAULTS,
  DEADLINE_MS,

  /** Every word of every transcribed lyric line, in source order, with its timing in its source. */
  words(session) {
    const out = [];
    for (const line of session.lyrics.sorted) {
      if (!line.transcribed) continue;
      const lineNs = line.location.value ?? 0;
      (line.words.value ?? []).forEach((w, i) => {
        out.push({
          key: `${line.id}:${i}`,
          lineId: line.id,
          lineText: line.text.value ?? '',
          index: i,
          word: w.word,
          sourceUid: line.sourceUid.value,
          startNs: lineNs + w.offset,
          lengthNs: w.length,
        });
      });
    }
    return out;
  },

  /** Whether the session has lyric lines but none with word timing (ruler lines only). */
  onlyRulerLyrics(session) {
    const lines = session.lyrics.sorted;
    return lines.length > 0 && lines.every((l) => !l.transcribed);
  },

  /**
   * Load every track's active playlist and its clips, so words can be placed on the timeline,
   * and the warp markers of the clips that play transcribed audio, so a word on a warped
   * (time-stretched) vocal is placed where it is heard.
   */
  async loadClips(session) {
    const lanes = [];
    for (const track of session.tracks.items) {
      const lane = session.playlistFor(track);
      if (!lane) continue;
      await lane.clips.load();
      lanes.push(lane);
    }
    await Promise.all(lanes.map((l) => l.clips.membersReady()));
    const sung = new Set(session.lyrics.sorted.filter((l) => l.transcribed).map((l) => l.sourceUid.value));
    const clips = lanes.flatMap((l) => l.clips.items).filter((c) => sung.has(c.sourceUid.value) && (!c.clipType.value || c.clipType.value === 'audio'));
    await Promise.all(clips.map((c) => c.warps?.load().catch(() => undefined)));
  },

  /** Clips this Add On wrote are named "Stutter <word> <n>". */
  isStutterClip(clip) {
    return /^Stutter .+ \d+$/.test(clip.name.value ?? '');
  },

  /** The clip's warp markers on the timeline: [{ tick, ns }], inside the clip, in tick order. */
  warpPoints(clip) {
    const start = clip.start.value ?? 0;
    const stop = clip.stop.value ?? start;
    let markers = [];
    try { markers = clip.warps?.markers ?? []; } catch { /* not loaded */ }
    return markers.map((m) => ({ tick: start + m.start, ns: m.sourceStart })).filter((p) => p.tick > start && p.tick < stop);
  },

  /**
   * Whether a clip is warped or time-stretched: it has warp markers, or its length on the
   * timeline is not its source span (a stretched trim). Such a clip is sliced with LUNA's copy
   * (`copyRange`), which keeps the stretch, instead of new clips on the raw source.
   */
  isWarped(timeline, clip) {
    if (AddOnLogic.warpPoints(clip).length) return true;
    const s = clip.sourceStart.value;
    const e = clip.sourceStop.value;
    if (s === undefined || e === undefined || clip.start.value === undefined || clip.stop.value === undefined) return false;
    const heard = timeline.seconds(clip.stop.value) - timeline.seconds(clip.start.value);
    return Math.abs(heard - (e - s) / NS) > 0.002;
  },

  /**
   * The tick at which a clip plays a position in its source. Follows the clip's warp markers
   * (straight lines in time between them, as LUNA plays them); an unwarped clip plays its
   * source at speed from its start.
   */
  tickForSourceNs(timeline, clip, ns) {
    const startTick = clip.start.value;
    const s0 = clip.sourceStart.value;
    if (!AddOnLogic.isWarped(timeline, clip)) {
      return Math.round(timeline.tickAtSeconds(timeline.seconds(startTick) + (ns - s0) / NS));
    }
    const pts = [{ tick: startTick, ns: s0 }, ...AddOnLogic.warpPoints(clip), { tick: clip.stop.value, ns: clip.sourceStop.value }];
    let i = 0;
    while (i < pts.length - 2 && ns > pts[i + 1].ns) i++;
    const a = pts[i];
    const b = pts[i + 1];
    const t0 = timeline.seconds(a.tick);
    const t1 = timeline.seconds(b.tick);
    const at = b.ns === a.ns ? t0 : t0 + ((ns - a.ns) / (b.ns - a.ns)) * (t1 - t0);
    return Math.round(timeline.tickAtSeconds(at));
  },

  /**
   * Where a word plays on the timeline: each unmuted audio clip on a track's active playlist that
   * plays the word's start. Usually one (the vocal); a copied chorus gives several.
   */
  placements(session, word) {
    const found = [];
    for (const track of session.tracks.items) {
      const lane = session.playlistFor(track);
      if (!lane) continue;
      for (const clip of lane.clips.items) {
        if (clip.clipType.value && clip.clipType.value !== 'audio') continue;
        if (clip.muted.value === true) continue;
        if (AddOnLogic.isStutterClip(clip)) continue; // our own repeats play the word's start too
        if (/^Stutter /.test(track.name.value ?? '')) continue; // ...and copies of a warped vocal keep its name until renamed
        if (clip.sourceUid.value !== word.sourceUid) continue;
        const s = clip.sourceStart.value;
        const e = clip.sourceStop.value;
        if (s === undefined || e === undefined || word.startNs < s || word.startNs >= e) continue;
        found.push({
          track,
          clip,
          tick: AddOnLogic.tickForSourceNs(session.musical.timeline, clip, word.startNs),
        });
      }
    }
    return found.sort((a, b) => a.tick - b.tick);
  },

  /** The word whose timeline span holds a tick, on one of the given tracks (or any track). */
  wordAtTick(session, words, tick, trackIds) {
    for (const w of words) {
      for (const p of AddOnLogic.placements(session, w)) {
        if (trackIds?.length && !trackIds.includes(p.track.id)) continue;
        const end = AddOnLogic.tickForSourceNs(session.musical.timeline, p.clip, w.startNs + w.lengthNs);
        if (tick >= p.tick && tick < end) return { word: w, placement: p };
      }
    }
    return undefined;
  },

  /** Ticks between repeats for a grid name. */
  gridTicks(grid) {
    return Math.round(Luna.WHOLE_NOTE * (GRIDS[grid] ?? GRIDS['1/16']));
  },

  /**
   * The gaps between repeats in ticks, from the word backwards (gaps[0] is the one that ends on
   * the word). Accelerate off: `repeats` equal grid steps. On: the curve's gaps from the fastest
   * note up, as many as fit the span, scaled so they fill it exactly.
   */
  gaps(options = {}) {
    const opts = { ...DEFAULTS, ...options };
    if (!opts.accelerate) {
      const n = Math.max(1, Math.min(32, Math.round(opts.repeats)));
      return Array(n).fill(AddOnLogic.gridTicks(opts.grid));
    }
    const span = Math.round(Luna.WHOLE_NOTE * (SPANS[opts.span] ?? SPANS['1 bar']));
    const fastest = Luna.WHOLE_NOTE * (FASTEST[opts.fastest] ?? FASTEST['1/64']);
    const curve = CURVES[opts.curve] ?? CURVES.halving;
    const raw = [];
    let sum = 0;
    for (let j = 0; raw.length < MAX_REPEATS; j++) {
      const g = fastest * curve(j);
      if (raw.length > 0 && sum + g > span + 1e-6) break;
      raw.push(g);
      sum += g;
    }
    const gaps = raw.map((g) => Math.max(1, Math.round((g * span) / sum)));
    gaps[gaps.length - 1] += span - gaps.reduce((a, g) => a + g, 0); // rounding goes to the slowest gap
    return gaps;
  },

  /**
   * Where `count` repeats start before the word for a feel other than straight, earliest first,
   * from LUNA's grid lines (`timeline.gridTicks`). The word is rarely exactly on a line, so the
   * pattern is taken from the line nearest the word and shifted by the same amount: the last
   * repeat's step still ends on the word, and the long and short steps fall where the bar puts
   * them. Where the session start leaves too few lines, the missing ones are placed before 0
   * (so `problem()` refuses the plan).
   */
  feelStarts(timeline, wordTick, count, grid, feel) {
    const g = GRID_VALUES[grid] ?? GRID_VALUES['1/16'];
    const step = Luna.WHOLE_NOTE * (GRIDS[grid] ?? GRIDS['1/16']);
    const from = Math.max(0, Math.floor(wordTick - (count + 2) * step * 2 - Luna.WHOLE_NOTE));
    const to = Math.ceil(wordTick + 2 * step) + 1;
    let lines;
    if (feel === 'swing') {
      // Long-short pairs: every second straight line moves to 2/3 of its pair.
      lines = timeline.gridTicks(from, to, g, 'normal').map((t) => {
        const bar = timeline.tickAtBar(timeline.barBeat(t).bar);
        const index = Math.round((t - bar) / step);
        return index % 2 === 1 ? Math.round(t + step / 3) : t;
      });
    } else {
      lines = timeline.gridTicks(from, to, g, FEELS[feel] ?? 'normal');
    }
    lines = [...new Set(lines)].sort((a, b) => a - b);
    let g0 = lines[0] ?? wordTick;
    for (const t of lines) if (Math.abs(t - wordTick) < Math.abs(g0 - wordTick)) g0 = t;
    const offset = wordTick - g0;
    const before = lines.filter((t) => t < g0).slice(-count).map((t) => t + offset);
    while (before.length < count) before.unshift((before[0] ?? wordTick) - Math.round(step)); // past the session start
    return before;
  },

  /**
   * The repeats to write, earliest first: where each sits (ticks), which part of the source it
   * plays (ns), and its clip gain (dB). The last repeat's gap ends on the word. Each repeat plays
   * `slicePercent` of its own gap from the word's start (at least 5 ms), so it never runs into
   * the next one. With a feel (dotted, triplet, swing) the repeats sit on LUNA's grid lines for
   * it; Accelerate keeps its own spacing.
   */
  plan(session, word, placement, options = {}) {
    const opts = { ...DEFAULTS, ...options };
    const tl = session.musical.timeline;
    const pct = Math.max(1, Math.min(100, opts.slicePercent)) / 100;
    const srcStart = Math.max(0, Math.round(word.startNs + opts.nudgeMs * 1e6));

    let starts;
    if (!opts.accelerate && opts.feel && opts.feel !== 'straight' && FEELS[opts.feel]) {
      const n = Math.max(1, Math.min(32, Math.round(opts.repeats)));
      starts = AddOnLogic.feelStarts(tl, placement.tick, n, opts.grid, opts.feel);
    } else {
      starts = [];
      let at = placement.tick;
      for (const gap of AddOnLogic.gaps(opts)) { at -= gap; starts.unshift(at); }
    }

    const out = [];
    starts.forEach((startTick, i) => {
      const next = starts[i + 1] ?? placement.tick;
      const from = Math.max(0, startTick); // a start before 0 is refused by problem(); keep the maths finite
      const room = tl.seconds(next) - tl.seconds(from); // seconds until the next repeat
      const len = Math.min(room, Math.max(0.005, room * pct));
      const stopTick = Math.max(startTick + 1, startTick + Math.round(tl.tickAtSeconds(tl.seconds(from) + len) - from));
      out.push({ startTick, stopTick, sourceStartNs: srcStart, sourceStopNs: srcStart + Math.round(len * NS) });
    });
    const n = out.length;
    out.forEach((r, i) => {
      r.gainDb = n === 1 ? 0 : Math.round(opts.rampDb * (1 - i / (n - 1)) * 10) / 10 + 0; // + 0 turns -0 into 0
    });
    return out;
  },

  /**
   * A value typed into a slider's number: the first number in the text ("-12 dB", "+5", "75%"),
   * snapped to the slider's step and kept within its range. `undefined` when there is no number.
   */
  sliderValue(text, { min, max, step = 1 }) {
    const m = /[-+]?\d*[.,]?\d+/.exec(String(text ?? ''));
    if (!m) return undefined;
    const n = Number(m[0].replace(',', '.'));
    if (!Number.isFinite(n)) return undefined;
    const snapped = Math.round((n - min) / step) * step + min;
    return Math.min(max, Math.max(min, Math.round(snapped * 1e6) / 1e6)) + 0;
  },

  /**
   * The audio clips the selection covers: on a selected track, overlapping the selected range
   * (a point selection: the clip under it). Not our own stutter repeats.
   */
  selectedClips(session, selection) {
    const tracks = selection?.tracks ?? [];
    const start = selection?.start ?? null;
    if (!tracks.length || start === null) return [];
    const stop = Math.max(selection.stop ?? start, start + 1);
    const out = [];
    for (const id of tracks) {
      const track = session.tracks.byId(id);
      const lane = track && session.playlistFor(track);
      if (!lane) continue;
      for (const clip of lane.clips.items) {
        if (clip.clipType.value && clip.clipType.value !== 'audio') continue;
        if (AddOnLogic.isStutterClip(clip)) continue;
        if ((clip.start.value ?? 0) < stop && (clip.stop.value ?? 0) > start) out.push(clip);
      }
    }
    return out;
  },

  /** The clips no transcribed lyric line falls in: LUNA hasn't transcribed what they play. */
  untranscribed(session, clips) {
    const lines = session.lyrics.sorted.filter((l) => l.transcribed);
    return clips.filter((clip) => {
      const from = clip.sourceStart.value ?? 0;
      const to = clip.sourceStop.value ?? from;
      return !lines.some((l) => {
        if (l.sourceUid.value !== clip.sourceUid.value) return false;
        const at = l.location.value ?? 0;
        return at < to && at + Math.max(1, l.length.value ?? 0) > from;
      });
    });
  },

  /** Fade length in ns: the chosen one, shortened so a fade in and out fit the shortest slice. */
  fadeNs(plan, fadeMs) {
    if (!(fadeMs > 0) || !plan.length) return 0;
    const shortest = Math.min(...plan.map((r) => r.sourceStopNs - r.sourceStartNs));
    return Math.max(0, Math.min(Math.round(fadeMs * 1e6), Math.floor(shortest / 3)));
  },

  /**
   * Write a clip's gain in dB.
   *
   * LUNA 3 keeps clip gain on the clip's own gain control, `<clip>/controls/gain` (SDK evidence
   * fact 228): that is what it plays and draws. The clip's `gain` column is only kept for older
   * readers, and a direct write to a column makes "no knock-on edits" (fact 117), so v0.2, which
   * wrote only the column, changed nothing you could hear or see. Now the control's value is
   * written, and the column too so the two agree. Both go as float literals (-6.0): LUNA reads
   * some numbers by JSON type and takes a bare -6 as 0 (facts 82, 142).
   */
  async setClipGain(clip, db) {
    const store = clip.client.store;
    await store.set(`${clip.path}/controls/gain`, 'value', db, Luna.float(db));
    await store.set(clip.path, 'gain', db, Luna.float(db));
  },

  /**
   * The words to list for LUNA's selection: those whose clip is on a selected track and overlaps
   * the selected range (a point selection counts as the clip under it). If no clip on those
   * tracks overlaps, every word on them. No tracks selected: none.
   */
  selectedWords(session, words, selection) {
    const tracks = selection?.tracks ?? [];
    if (!tracks.length) return [];
    const start = selection.start ?? null;
    const stop = Math.max(selection.stop ?? start ?? 0, (start ?? 0) + 1);
    const onTracks = [];
    const inRange = [];
    for (const w of words) {
      const ps = AddOnLogic.placements(session, w).filter((p) => tracks.includes(p.track.id));
      if (!ps.length) continue;
      onTracks.push(w);
      if (start !== null && ps.some((p) => (p.clip.start.value ?? 0) < stop && (p.clip.stop.value ?? 0) > start)) inRange.push(w);
    }
    return inRange.length ? inRange : onTracks;
  },

  /** Why a plan can't be written, or '' when it can. `warped`: the word is on a warped clip. */
  problem(plan, { warped = false } = {}) {
    if (!plan.length) return 'Nothing to write.';
    if (plan[0].startTick < 0) return 'The stutter would start before the session start. Use fewer repeats or a shorter grid.';
    if (warped && plan.length > MAX_WARPED_REPEATS) return `This vocal is warped, so each repeat is its own copy: use at most ${MAX_WARPED_REPEATS} repeats (a shorter span or a slower fastest note).`;
    return '';
  },

  /**
   * Run `body` as one LUNA transaction that can never be left open. A batch transaction holds
   * LUNA's session database until the commit, and LUNA keeps it open even after this page goes
   * away (SDK evidence fact 249), so a step that never answers would freeze LUNA until a force
   * quit. Past `deadlineMs` this gives up: the SDK aborts the transaction (undoing what it did)
   * and `body`'s `step()` refuses to send anything more.
   */
  async guardedTransaction(session, name, body, deadlineMs = DEADLINE_MS) {
    let timer;
    let stopped = false;
    const cancelled = () => new Error(`LUNA did not answer within ${deadlineMs / 1000} s, so "${name}" was cancelled and nothing was changed.`);
    const step = async (fn) => {
      if (stopped) throw cancelled();
      const value = await fn();
      if (stopped) throw cancelled();
      return value;
    };
    // Noted outside LUNA (main.js keeps it in a preference), so a window closed mid-batch, which
    // LUNA 3.1.3 unloads at once, is found and ended the next time the Add On opens.
    await AddOnLogic.journal?.begin(session, name).catch?.(() => undefined);
    try {
      return await session.transaction(name, () => Promise.race([
        body(step),
        new Promise((_, reject) => { timer = setTimeout(() => { stopped = true; reject(cancelled()); }, deadlineMs); }),
      ]));
    } finally {
      stopped = true;
      clearTimeout(timer);
      await AddOnLogic.journal?.end(session).catch?.(() => undefined);
    }
  },

  /** Set by main.js: { begin(session, name), end(session) }, each a promise. None in tests. */
  journal: undefined,

  /**
   * Run one edit that is its own undo step (LUNA's copy), giving up past `deadlineMs`: then any
   * transaction it left open is aborted, so LUNA is never left locked.
   */
  async withDeadline(session, what, fn, deadlineMs = DEADLINE_MS) {
    let timer;
    try {
      return await Promise.race([
        fn(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`LUNA did not answer within ${deadlineMs / 1000} s while ${what}, so it was stopped.`)), deadlineMs); }),
      ]);
    } catch (e) {
      await session.abortTransaction().catch(() => undefined);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Copy each repeat's slice from the warped vocal onto `track` with LUNA's own copy
   * (`seg.copyRange`, SDK 3.1.3): the copy plays the same audio as the vocal, with its clip gain
   * and time stretch, its warp markers set again in the right places and no fades. Each slice
   * starts where the word (plus the nudge) is heard and is as long on the timeline as the
   * repeat. Each copy is one undo step and waits for LUNA to list it, so it can't run inside a
   * batch transaction.
   */
  async copySlices(session, word, placement, plan, track, { nudgeMs = 0, deadlineMs = DEADLINE_MS } = {}) {
    const tl = session.musical.timeline;
    const lane = session.playlistFor(placement.track);
    if (!lane) throw new Error('The vocal track has no playlist.');
    await lane.compiledClips.load();
    await lane.compiledClips.membersReady?.();
    const from = AddOnLogic.tickForSourceNs(tl, placement.clip, Math.max(0, Math.round(word.startNs + nudgeMs * 1e6)));
    const seg = lane.compiledClips.inOrder().find((g) => g.clipUid.value === placement.clip.id && g.start.value <= from && g.stop.value > from);
    if (!seg) throw new Error(`Another clip covers "${word.word}" on the vocal track, so it can't be copied cleanly.`);
    const out = [];
    for (const r of plan) {
      const to = Math.min(seg.stop.value, from + (r.stopTick - r.startTick));
      out.push(await AddOnLogic.withDeadline(session, 'copying a slice', () => seg.copyRange(from, to, { toTick: r.startTick, trackUid: track.id }), deadlineMs));
    }
    return out;
  },

  /**
   * Write the stutter: a new track named after the word with one clip per repeat, then each
   * repeat's gain and short fades. Resolves to the new track.
   *
   * Two undo steps, kept apart on purpose. Inside a batch, LUNA holds back everything the batch
   * makes until the commit, so the new track and its clips can't be read, faded or reliably
   * written to yet (v0.1 did all of it in one batch: the fades were silently skipped, and a
   * stalled write left LUNA frozen). The first step is only `newTrack` + `insertClip`, the
   * pattern the SDK has verified on a live LUNA; the second runs on the committed clips.
   */
  async create(session, word, placement, plan, options = {}) {
    const opts = { ...DEFAULTS, ...options };
    const warped = opts.warped ?? AddOnLogic.isWarped(session.musical.timeline, placement.clip);
    const why = AddOnLogic.problem(plan, { warped });
    if (why) throw new Error(why);
    const stem = placement.track.stemFormat?.value === 'stereo' ? 'stereo' : 'mono';
    const label = word.word.replace(/[^\p{L}\p{N}'-]/gu, '') || 'word';
    const deadline = opts.deadlineMs ?? DEADLINE_MS + 100 * plan.length; // up to 64 clips on a long roll

    // Step 1: the track and its clips.
    let track;
    const clips = [];
    const folderUid = placement.track.folderUid?.value ?? undefined; // same folder as the vocal
    const newTrack = () => session.newTrack({ name: `Stutter ${label}`, stemFormat: stem, makeNameUnique: true, ...(folderUid ? { folderUid } : {}) });
    if (warped) {
      // A warped vocal: the track on its own, then a copy of the vocal per repeat (see copySlices).
      await AddOnLogic.guardedTransaction(session, `Lyric Stutter "${label}"`, async (step) => { [track] = await step(newTrack); }, deadline);
      try {
        await Luna.settle(() => track.playlistUid.value !== undefined, 'stutter track', { timeoutMs: deadline, refresh: () => session.tracks.reload() });
        clips.push(...await AddOnLogic.copySlices(session, word, placement, plan, track, { nudgeMs: opts.nudgeMs, deadlineMs: opts.deadlineMs ?? DEADLINE_MS }));
      } catch (e) {
        await track.delete().catch(() => undefined); // don't leave half a stutter
        throw e;
      }
    } else await AddOnLogic.guardedTransaction(session, `Lyric Stutter "${label}"`, async (step) => {
      [track] = await step(newTrack);
      let playlistUid; // known after the first clip, which saves LUNA a lookup per repeat
      for (const [i, r] of plan.entries()) {
        const clip = await step(() => session.insertClip({
          ...(playlistUid ? { playlistUid } : { trackUid: track.id }),
          sourceUid: word.sourceUid,
          startTick: r.startTick,
          stopTick: r.stopTick,
          sourceStartNs: r.sourceStartNs,
          sourceStopNs: r.sourceStopNs,
          name: `Stutter ${label} ${i + 1}`,
          lengthFollows: 'time', // a tempo change must not stretch the slices
        }));
        playlistUid ??= /\/playlists\/([^/]+)\/clips\//.exec(clip.path ?? '')?.[1];
        clips.push(clip);
      }
    }, deadline);

    // Wait for the commit to show the track, its active playlist and the clips.
    await Luna.settle(() => track.playlistUid.value !== undefined && clips.every((c) => c.start.value !== undefined), 'stutter clips', {
      timeoutMs: deadline,
      refresh: async () => {
        await session.tracks.reload();
        await session.playlistFor(track)?.clips.reload();
      },
    });

    // Step 2, on the committed track and clips: move the track right under the vocal (LUNA
    // makes it last; reorder needs it listed, so not inside step 1), then gains and fades.
    const lane = session.playlistFor(track);
    // A copy keeps the vocal's own clip gain: the build-up goes on top of it.
    const base = warped ? (placement.clip.gain.value ?? 0) : 0;
    const gains = plan.map((r, i) => [clips[i], Math.round((r.gainDb + base) * 10) / 10]).filter(([, db]) => db !== base);
    const fadeNs = AddOnLogic.fadeNs(plan, opts.fadeMs);
    const fades = lane && fadeNs > 0;
    const anchor = session.tracks.byId(placement.track.id);
    {
      await AddOnLogic.guardedTransaction(session, `Lyric Stutter "${label}" gains and fades`, async (step) => {
        if (anchor) await step(() => session.reorder([track], { after: anchor }).catch(() => undefined)); // if refused, it stays last
        if (warped) for (const [i, clip] of clips.entries()) await step(() => clip.name.set(`Stutter ${label} ${i + 1}`)); // copies carry the vocal's name
        for (const [clip, db] of gains) await step(() => AddOnLogic.setClipGain(clip, db));
        if (fades) {
          await step(() => lane.addFades({ startTick: plan[0].startTick, stopTick: plan[plan.length - 1].stopTick, lengthNs: fadeNs }));
        }
      }, deadline);
    }
    return track;
  },

  // ---- Try Another (SDK 3.1.3: session.undoHistory and session.undoTo) ----

  /** The current undo entry: the one the next undo would undo, or the origin when there is none. */
  undoPoint(session) {
    return session.undoUid.value ?? Luna.UNDO_ORIGIN_UID;
  },

  /**
   * create(), noting where LUNA's undo history stood before and after, so Try Another can go
   * back to just before this stutter. Resolves to { track, record }; `record` is plain data,
   * kept across the window closing.
   */
  async build(session, word, placement, plan, options = {}) {
    await session.undoHistory.load().catch(() => undefined);
    const beforeUid = AddOnLogic.undoPoint(session);
    const track = await AddOnLogic.create(session, word, placement, plan, options);
    // LUNA records an entry as each edit lands; let the last one show before reading it.
    await Luna.settle(() => AddOnLogic.undoPoint(session) !== beforeUid, 'undo entry', { timeoutMs: options.entryWaitMs ?? 2000 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, options.entrySettleMs ?? 150));
    return {
      track,
      record: {
        sessionUid: session.id,
        beforeUid,
        afterUid: AddOnLogic.undoPoint(session),
        trackId: track.id,
        trackName: track.name.value ?? '',
        wordKey: word.key,
        vocalTrackId: placement.track.id,
        vocalClipId: placement.clip.id,
      },
    };
  },

  /**
   * Why Try Another can't undo the last stutter now, or '' when it can: only while the newest
   * undo entry is still the stutter's own, so it never undoes something the user did since.
   */
  tryAnotherProblem(session, record) {
    if (!record || !session || record.sessionUid !== session.id) return 'Create a stutter first.';
    if (AddOnLogic.undoPoint(session) !== record.afterUid) return 'Something was edited after the last stutter, so Try Another is off (it would undo that too). Create a new stutter instead.';
    if (record.beforeUid !== Luna.UNDO_ORIGIN_UID && session.undoHistory.items.length && !session.undoHistory.byId(record.beforeUid)) {
      return "LUNA's undo history no longer goes back to before the last stutter.";
    }
    return '';
  },

  /**
   * Undo the last stutter in one step back through LUNA's history (`session.undoTo`), to the
   * entry just before it: its track, clips, gains and fades all go. If the track is somehow
   * still listed afterwards, it is deleted.
   */
  async undoLast(session, record) {
    const why = AddOnLogic.tryAnotherProblem(session, record);
    if (why) throw new Error(why);
    await session.undoTo(record.beforeUid);
    await Luna.settle(() => !session.tracks.byId(record.trackId), 'stutter track undone', { timeoutMs: 3000, refresh: () => session.tracks.reload() }).catch(() => undefined);
    const left = session.tracks.byId(record.trackId);
    if (left) await left.delete();
  },

  /**
   * The settings for Try Another's `attempt`-th variation (1, 2, ...) of `base`: a nearby
   * repeat count (or the next Accelerate curve), slice length and build-up, the same every time
   * for the same attempt. Grid and feel stay as chosen.
   */
  variation(base, attempt) {
    let seed = (attempt * 2654435761 + 977) >>> 0; // mulberry32
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const opts = { ...DEFAULTS, ...base };
    const v = { ...opts };
    if (opts.accelerate) {
      const curves = Object.keys(CURVES);
      v.curve = curves[(curves.indexOf(opts.curve) + attempt) % curves.length];
    } else {
      v.repeats = clamp(opts.repeats + pick([-2, -1, 1, 1, 2]), 1, 16);
    }
    v.slicePercent = clamp(Math.round((opts.slicePercent + pick([-25, -15, -10, 10, 15, 25])) / 5) * 5, 20, 100);
    v.rampDb = clamp(opts.rampDb + pick([-6, -3, 3, 6]), -36, 0);
    return v;
  },

  // ---- Undo All: remove everything the last stutter made ----

  /** Why Undo All has nothing to do, or '' when it can remove the last stutter. */
  undoAllProblem(session, record) {
    if (!record || !session || record.sessionUid !== session.id) return 'Nothing to undo: make a stutter first.';
    if (!session.tracks.byId(record.trackId)) return "The last stutter's track is already gone.";
    return '';
  },

  /**
   * Remove the last stutter: its track, clips, gains and fades. While the stutter is still the
   * newest thing in LUNA's undo history this is one step back through it (`undoTo`), as Try
   * Another does. Once something else was edited, LUNA's undo can't skip over it, so the
   * stutter's track is deleted instead, as a new edit (one undo step), and the user's own edits
   * stay. Resolves to 'undone' or 'deleted'.
   */
  async undoAll(session, record, { deadlineMs = DEADLINE_MS } = {}) {
    const why = AddOnLogic.undoAllProblem(session, record);
    if (why) throw new Error(why);
    if (!AddOnLogic.tryAnotherProblem(session, record)) {
      await AddOnLogic.undoLast(session, record);
      return 'undone';
    }
    const track = session.tracks.byId(record.trackId);
    await AddOnLogic.withDeadline(session, 'removing the stutter track', () => track.delete(), deadlineMs);
    return 'deleted';
  },

  // ---- The last stutter's record, kept in the session (survives the window closing) ----

  MEMORY: 'com.connor.lyric-stutter.last',

  /**
   * Keep `value` (plain data, or null to forget) in the session's own storage, a write LUNA
   * leaves out of the undo history, so it never gets in the way of Try Another's check.
   */
  async remember(session, value) {
    const store = session.storage.context(AddOnLogic.MEMORY);
    await store.load();
    if (value == null) {
      if ((store.records.value ?? []).includes('last')) await store.remove('last');
      return;
    }
    if ((store.records.value ?? []).includes('last')) await store.set('last', 'value', value);
    else await store.add('last', 'value', value);
  },

  /** What remember() kept for this session, or undefined. */
  async recall(session) {
    const store = session.storage.context(AddOnLogic.MEMORY);
    await store.load();
    if (!(store.records.value ?? []).includes('last')) return undefined;
    return store.value('last', 'value').value ?? undefined;
  },

  /** What a variation changed, for the status line: "5 repeats · 60% slice · -12 dB build-up". */
  describe(opts) {
    const first = opts.accelerate ? `${opts.curve} curve` : `${opts.repeats} repeat${opts.repeats === 1 ? '' : 's'}`;
    return `${first} · ${opts.slicePercent}% slice · ${opts.rampDb === 0 ? 'flat' : `${opts.rampDb} dB build-up`}`;
  },
};

globalThis.AddOnLogic = AddOnLogic;
