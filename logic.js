// Lyric Stutter: logic that does not touch the DOM, so tests can exercise it against Luna.MockEngine.
//
// The idea: pick a sung word from LUNA's transcribed lyrics, take the first part of it, and repeat
// that slice on a new track on a rhythmic grid so the repeats lead straight into the word on the
// vocal track ("h-h-h-hello"). No audio is processed: every repeat is a short clip that plays the
// same source file as the vocal, from the word's start. The track and clips are one undo step,
// the gains and fades a second (see create()).
//
// Units: transcribed lyrics are nanoseconds into their source file (word offsets are from the
// line's start); the timeline is ticks. A word reaches the timeline through the clip that plays
// that part of the source.

const NS = 1e9;

/** How long a write may take before it is cancelled and undone, so LUNA is never left locked. */
const DEADLINE_MS = 5000;

/** Grid choices, as fractions of a whole note. */
const GRIDS = {
  '1/4': 1 / 4,
  '1/8': 1 / 8,
  '1/8T': 1 / 12,
  '1/16': 1 / 16,
  '1/16T': 1 / 24,
  '1/32': 1 / 32,
};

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

  /** Load every track's active playlist and its clips, so words can be placed on the timeline. */
  async loadClips(session) {
    const lanes = [];
    for (const track of session.tracks.items) {
      const lane = session.playlistFor(track);
      if (!lane) continue;
      await lane.clips.load();
      lanes.push(lane);
    }
    await Promise.all(lanes.map((l) => l.clips.membersReady()));
  },

  /** Clips this Add On wrote are named "Stutter <word> <n>". */
  isStutterClip(clip) {
    return /^Stutter .+ \d+$/.test(clip.name.value ?? '');
  },

  /** The tick at which a clip plays a position in its source, ignoring warp markers. */
  tickForSourceNs(timeline, clip, ns) {
    const at = timeline.seconds(clip.start.value) + (ns - clip.sourceStart.value) / NS;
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
   * The repeats to write, earliest first: where each sits (ticks), which part of the source it
   * plays (ns), and its clip gain (dB). The last repeat's gap ends on the word. Each repeat plays
   * `slicePercent` of its own gap from the word's start (at least 5 ms), so it never runs into
   * the next one.
   */
  plan(session, word, placement, options = {}) {
    const opts = { ...DEFAULTS, ...options };
    const tl = session.musical.timeline;
    const gaps = AddOnLogic.gaps(opts);
    const pct = Math.max(1, Math.min(100, opts.slicePercent)) / 100;
    const srcStart = Math.max(0, Math.round(word.startNs + opts.nudgeMs * 1e6));

    const out = [];
    let at = placement.tick;
    for (const gap of gaps) {
      const next = at;
      at -= gap;
      const startTick = at;
      const room = tl.seconds(next) - tl.seconds(startTick); // seconds until the next repeat
      const len = Math.min(room, Math.max(0.005, room * pct));
      const stopTick = Math.max(startTick + 1, Math.round(tl.tickAtSeconds(tl.seconds(startTick) + len)));
      out.push({ startTick, stopTick, sourceStartNs: srcStart, sourceStopNs: srcStart + Math.round(len * NS) });
    }
    out.reverse();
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

  /** Why a plan can't be written, or '' when it can. */
  problem(plan) {
    if (!plan.length) return 'Nothing to write.';
    if (plan[0].startTick < 0) return 'The stutter would start before the session start. Use fewer repeats or a shorter grid.';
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
    try {
      return await session.transaction(name, () => Promise.race([
        body(step),
        new Promise((_, reject) => { timer = setTimeout(() => { stopped = true; reject(cancelled()); }, deadlineMs); }),
      ]));
    } finally {
      stopped = true;
      clearTimeout(timer);
    }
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
    const why = AddOnLogic.problem(plan);
    if (why) throw new Error(why);
    const stem = placement.track.stemFormat?.value === 'stereo' ? 'stereo' : 'mono';
    const label = word.word.replace(/[^\p{L}\p{N}'-]/gu, '') || 'word';
    const deadline = opts.deadlineMs ?? DEADLINE_MS + 100 * plan.length; // up to 64 clips on a long roll

    // Step 1: the track and its clips.
    let track;
    const clips = [];
    await AddOnLogic.guardedTransaction(session, `Lyric Stutter "${label}"`, async (step) => {
      const folderUid = placement.track.folderUid?.value ?? undefined; // same folder as the vocal
      [track] = await step(() => session.newTrack({ name: `Stutter ${label}`, stemFormat: stem, makeNameUnique: true, ...(folderUid ? { folderUid } : {}) }));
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
    const gains = plan.map((r, i) => [clips[i], r.gainDb]).filter(([, db]) => db !== 0);
    const fadeNs = AddOnLogic.fadeNs(plan, opts.fadeMs);
    const fades = lane && fadeNs > 0;
    const anchor = session.tracks.byId(placement.track.id);
    {
      await AddOnLogic.guardedTransaction(session, `Lyric Stutter "${label}" gains and fades`, async (step) => {
        if (anchor) await step(() => session.reorder([track], { after: anchor }).catch(() => undefined)); // if refused, it stays last
        for (const [clip, db] of gains) await step(() => AddOnLogic.setClipGain(clip, db));
        if (fades) {
          await step(() => lane.addFades({ startTick: plan[0].startTick, stopTick: plan[plan.length - 1].stopTick, lengthNs: fadeNs }));
        }
      }, deadline);
    }
    return track;
  },
};

globalThis.AddOnLogic = AddOnLogic;
