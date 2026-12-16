// Runs against Luna.MockEngine: no LUNA needed. `npm test`.
import { describe, expect, it } from 'vitest';
import { Luna } from '@uaudio/luna-builder-sdk';

globalThis.Luna = Luna; // logic.js is a classic script that reads the Luna global
await import('../logic.js');
const logic = globalThis.AddOnLogic;

const B = Luna.TICKS_PER_BEAT; // 120 BPM in the mock: one beat = 0.5 s

// A vocal clip at bar 2 (tick 4B, 2 s) playing src1 from 0 s. One transcribed line at 2 s
// into the source: "hello" (2.0-2.4 s) and "world" (2.5-3.1 s). So "hello" sits at 4 s = beat 8.
// `holdBatchPushes` makes the mock behave like real LUNA inside a batch transaction: nothing the
// batch makes is pushed (or listed) until the commit.
async function connected(engineOptions = {}) {
  const engine = new Luna.MockEngine(engineOptions);
  engine.addSession('abc', { tracks: ['Vocal'], name: 'Demo', packageUid: 'pkg_abc' });
  engine.addSource('pkg_abc', 'src1', { name: 'vox.wav', stemFormat: 'mono', lengthNs: 20e9 });
  engine.addLyric('abc', { location: 2e9, length: 2e9, text: 'hello world', sourceUid: 'src1', words: [{ word: 'hello', offset: 0, length: 4e8 }, { word: 'world,', offset: 5e8, length: 6e8 }] });
  engine.addLyric('abc', { location: 16 * B, text: 'a ruler line' });
  await engine.settled();
  const luna = await Luna.connect({ port_: engine.port() });
  const session = await luna.session();
  await session.ready();
  await session.musical.ready();
  await session.insertClip({ trackUid: 'Vocal', sourceUid: 'src1', startTick: 4 * B, stopTick: 40 * B, sourceStartNs: 0, sourceStopNs: 18e9 });
  await session.lyrics.load();
  await luna.settled();
  await logic.loadClips(session);
  return { engine, luna, session };
}

const settle = async ({ engine, luna }) => { await engine.settled(); await luna.settled(); };

describe('Lyric Stutter', () => {
  it('lists the transcribed words with their source timing, skipping ruler lines', async () => {
    const { session } = await connected();
    const words = logic.words(session);
    expect(words.map((w) => [w.word, w.startNs, w.lengthNs])).toEqual([['hello', 2e9, 4e8], ['world,', 2.5e9, 6e8]]);
    expect(logic.onlyRulerLyrics(session)).toBe(false);
  });

  it('places a word on the timeline through the clip that plays it', async () => {
    const { session } = await connected();
    const [hello, world] = logic.words(session);
    expect(logic.placements(session, hello).map((p) => [p.track.id, p.tick])).toEqual([['Vocal', 8 * B]]);
    expect(logic.placements(session, world)[0].tick).toBe(9 * B);
  });

  it('finds the word under a tick, for following LUNA selection', async () => {
    const { session } = await connected();
    const words = logic.words(session);
    expect(logic.wordAtTick(session, words, 8 * B + 10)?.word.word).toBe('hello');
    expect(logic.wordAtTick(session, words, 9.5 * B)?.word.word).toBe('world,');
    expect(logic.wordAtTick(session, words, 2 * B)).toBeUndefined();
  });

  it('plans repeats on the grid, ending on the word, with a rising gain', async () => {
    const { session } = await connected();
    const [hello] = logic.words(session);
    const [p] = logic.placements(session, hello);
    const plan = logic.plan(session, hello, p, { repeats: 4, grid: '1/16', slicePercent: 50, rampDb: -9, nudgeMs: 0 });
    // 1/16 at 120 BPM = 0.125 s = B/4; slice = 50% of the step = 62.5 ms = B/8.
    expect(plan.map((r) => r.startTick)).toEqual([7 * B, 7.25 * B, 7.5 * B, 7.75 * B]);
    expect(plan.map((r) => r.stopTick - r.startTick)).toEqual(Array(4).fill(B / 8));
    expect(plan.every((r) => r.sourceStartNs === 2e9 && r.sourceStopNs === 2.0625e9)).toBe(true);
    expect(plan.map((r) => r.gainDb)).toEqual([-9, -6, -3, 0]);
  });

  it('plays the slice percentage of each grid step, and nudges the slice start', async () => {
    const { session } = await connected();
    const [hello] = logic.words(session);
    const [p] = logic.placements(session, hello);
    const full = logic.plan(session, hello, p, { repeats: 2, grid: '1/8', slicePercent: 100, nudgeMs: -10 });
    for (const r of full) expect(r.stopTick - r.startTick).toBe(B / 2); // the whole 1/8 step
    expect(full[0].sourceStartNs).toBe(1.99e9);
    expect(full[0].sourceStopNs - full[0].sourceStartNs).toBe(2.5e8);
    const quarter = logic.plan(session, hello, p, { repeats: 2, grid: '1/8', slicePercent: 25 });
    for (const r of quarter) expect(r.stopTick - r.startTick).toBe(B / 8);
  });

  it('accelerates by halving over the span, down to the fastest note', async () => {
    // 1 bar, fastest 1/64: gaps 1/2, 1/4, 1/8, 1/16, 1/32, 1/64, 1/64, filling the bar exactly.
    const W = Luna.WHOLE_NOTE;
    const back = logic.gaps({ accelerate: true, span: '1 bar', fastest: '1/64', curve: 'halving' });
    expect([...back].reverse()).toEqual([W / 2, W / 4, W / 8, W / 16, W / 32, W / 64, W / 64]);
    const fine = logic.gaps({ accelerate: true, span: '1 beat', fastest: '1/128', curve: 'halving' });
    expect(fine[0]).toBe(W / 128);
    expect(fine.reduce((a, g) => a + g, 0)).toBe(W / 4);

    const { session } = await connected();
    const [hello] = logic.words(session);
    const [p] = logic.placements(session, hello);
    const plan = logic.plan(session, hello, p, { accelerate: true, span: '1 beat', fastest: '1/32', curve: 'halving', slicePercent: 50 });
    expect(plan[0].startTick).toBe(7 * B); // one beat before the word
    expect(plan.map((r) => r.stopTick - r.startTick)).toEqual([B / 4, B / 8, B / 16, B / 16]);
  });

  it('offers smooth and linear curves that speed up steadily and fill the span', async () => {
    for (const curve of ['smooth', 'linear']) {
      const back = logic.gaps({ accelerate: true, span: '2 beats', fastest: '1/64', curve });
      expect(back.reduce((a, g) => a + g, 0)).toBe(Luna.WHOLE_NOTE / 2);
      for (let i = 1; i < back.length; i++) expect(back[i]).toBeGreaterThanOrEqual(back[i - 1]);
      expect(back.length).toBeGreaterThan(4);
    }
    const long = logic.gaps({ accelerate: true, span: '4 bars', fastest: '1/128', curve: 'linear' });
    expect(long.length).toBeLessThanOrEqual(logic.MAX_REPEATS);
  });

  it("sends clip gain to the clip's gain control, as a float literal", async () => {
    const { session } = await connected();
    const clip = session.playlistFor(session.tracks.byId('Vocal')).clips.items[0];
    const sent = [];
    const set = clip.client.store.set.bind(clip.client.store);
    clip.client.store.set = (path, name, value, wire) => { sent.push([path.replace(clip.path, '<clip>'), name, wire]); return set(path, name, value, wire); };
    await logic.setClipGain(clip, -6);
    // LUNA 3 plays and draws the control (fact 228); the column alone changed nothing in LUNA.
    expect(sent.map(([path, name]) => `${path}/${name}`)).toEqual(['<clip>/controls/gain/value', '<clip>/gain']);
    for (const [, , wire] of sent) {
      expect(wire).toBeInstanceOf(Luna.FloatLiteral);
      expect(wire.value).toBe(-6);
    }
  });

  it('refuses a stutter that would start before the session', async () => {
    const { session } = await connected();
    const [hello] = logic.words(session);
    const plan = logic.plan(session, hello, { tick: B / 2 }, { repeats: 4, grid: '1/8' });
    expect(logic.problem(plan)).toMatch(/before the session start/);
  });

  it('writes a new track of repeats, then their gains and fades, as two undo steps', async () => {
    const ctx = await connected();
    const { engine, session } = ctx;
    const [hello] = logic.words(session);
    const [p] = logic.placements(session, hello);
    const plan = logic.plan(session, hello, p, { repeats: 3, grid: '1/16', slicePercent: 25, rampDb: -6 });
    const before = engine.transactions.length;
    const track = await logic.create(session, hello, p, plan, { fadeMs: 4 });
    await settle(ctx);
    expect(engine.transactions.slice(before)).toEqual(['begin', 'commit', 'begin', 'commit']);
    expect(track.name.value).toBe('Stutter hello');
    const lane = session.playlistFor(track);
    await lane.clips.load();
    await lane.clips.membersReady();
    const clips = [...lane.clips.items].sort((a, b) => a.start.value - b.start.value);
    expect(clips.map((c) => [c.start.value, c.stop.value, c.sourceUid.value, c.sourceStart.value, c.gain.value])).toEqual([
      [7.25 * B, 7.3125 * B, 'src1', 2e9, -6],
      [7.5 * B, 7.5625 * B, 'src1', 2e9, -3],
      [7.75 * B, 7.8125 * B, 'src1', 2e9, 0],
    ]);
    await lane.compiledClips.load();
    await settle(ctx);
    expect(lane.compiledClips.inOrder().every((s) => s.fadeIn.value && s.fadeOut.value)).toBe(true);
    // The repeats play the word's start too, but the word stays placed on the vocal only.
    await logic.loadClips(session);
    expect(logic.placements(session, hello).map((p) => p.track.id)).toEqual(['Vocal']);
  });

  it('names the track from the word without punctuation', async () => {
    const ctx = await connected();
    const { session } = ctx;
    const [, world] = logic.words(session);
    const [p] = logic.placements(session, world);
    const track = await logic.create(session, world, p, logic.plan(session, world, p, { repeats: 2 }));
    await settle(ctx);
    expect(track.name.value).toBe('Stutter world');
  });

  // Regression: in real LUNA the batch transaction holds the session database open until the
  // commit, and LUNA keeps a transaction open even after the page goes away. v0.1 left LUNA
  // frozen (force quit) when a step inside the batch stalled. These run with the mock holding
  // pushes the way LUNA does.
  describe('against LUNA-like batch transactions', () => {
    const clipsOf = async (ctx, track) => {
      const lane = ctx.session.playlistFor(track);
      await lane.clips.load();
      await lane.clips.membersReady();
      await settle(ctx);
      return [...lane.clips.items].sort((a, b) => a.start.value - b.start.value);
    };

    it('writes the repeats, gains and fades and leaves no transaction open', async () => {
      const ctx = await connected({ holdBatchPushes: true });
      const { engine, session } = ctx;
      const [hello] = logic.words(session);
      const [p] = logic.placements(session, hello);
      const plan = logic.plan(session, hello, p, { repeats: 3, grid: '1/16', slicePercent: 25, rampDb: -6 });
      const track = await logic.create(session, hello, p, plan, { fadeMs: 4 });
      await settle(ctx);
      expect(engine.transactionsOpen('abc')).toBe(0);
      expect(track.name.value).toBe('Stutter hello');
      const clips = await clipsOf(ctx, track);
      expect(clips.map((c) => [c.start.value, c.gain.value])).toEqual([[7.25 * B, -6], [7.5 * B, -3], [7.75 * B, 0]]);
      const lane = session.playlistFor(track);
      await lane.compiledClips.load();
      await settle(ctx);
      expect(lane.compiledClips.inOrder().length).toBe(3);
      expect(lane.compiledClips.inOrder().every((s) => s.fadeIn.value && s.fadeOut.value)).toBe(true);
    });

    it('aborts the transaction, unlocking LUNA, when a step inside it stalls', async () => {
      const ctx = await connected({ holdBatchPushes: true });
      const { engine, session } = ctx;
      const [hello] = logic.words(session);
      const [p] = logic.placements(session, hello);
      const plan = logic.plan(session, hello, p, { repeats: 4 });
      const real = session.insertClip.bind(session);
      let calls = 0;
      session.insertClip = (o) => (++calls === 2 ? new Promise(() => {}) : real(o)); // LUNA never answers
      const before = engine.transactions.length;
      await expect(logic.create(session, hello, p, plan, { deadlineMs: 200 })).rejects.toThrow(/LUNA did not answer/);
      delete session.insertClip;
      await settle(ctx);
      expect(engine.transactions.slice(before)).toEqual(['begin', 'abort']);
      expect(engine.transactionsOpen('abc')).toBe(0);
      expect(calls).toBe(2); // nothing more is sent once it gives up
      // (Real LUNA rolls back what an aborted batch made; the mock only closes it.)
    });

    it('also aborts when a gain write stalls, after the clips are in', async () => {
      const ctx = await connected({ holdBatchPushes: true });
      const { engine, session } = ctx;
      const [hello] = logic.words(session);
      const [p] = logic.placements(session, hello);
      const plan = logic.plan(session, hello, p, { repeats: 3, rampDb: -6 });
      const real = session.insertClip.bind(session);
      session.insertClip = async (o) => {
        const clip = await real(o);
        return clip;
      };
      const realGain = logic.setClipGain;
      logic.setClipGain = () => new Promise(() => {}); // LUNA never answers
      const before = engine.transactions.length;
      await expect(logic.create(session, hello, p, plan, { deadlineMs: 300 })).rejects.toThrow(/LUNA did not answer/);
      delete session.insertClip;
      logic.setClipGain = realGain;
      await settle(ctx);
      expect(engine.transactions.slice(before)).toEqual(['begin', 'commit', 'begin', 'abort']);
      expect(engine.transactionsOpen('abc')).toBe(0);
    });
  });

  it('writes the build-up to each clip\'s gain control, which LUNA plays and draws', async () => {
    const ctx = await connected({ holdBatchPushes: true });
    const { session } = ctx;
    const [hello] = logic.words(session);
    const [p] = logic.placements(session, hello);
    const plan = logic.plan(session, hello, p, { repeats: 3, rampDb: -12 });
    const track = await logic.create(session, hello, p, plan);
    await settle(ctx);
    const lane = session.playlistFor(track);
    await lane.clips.load();
    await lane.clips.membersReady();
    const clips = [...lane.clips.items].sort((a, b) => a.start.value - b.start.value);
    const values = [];
    for (const c of clips) {
      await c.controls.load();
      await c.controls.membersReady();
      await settle(ctx);
      values.push(c.gainControl.value.value);
    }
    expect(values).toEqual([-12, -6, 0]);
  });

  it('puts the stutter track right under the vocal, not at the end', async () => {
    const ctx = await connected({ holdBatchPushes: true });
    const { session } = ctx;
    await session.newTrack({ name: 'Keys' });
    await settle(ctx);
    const [hello] = logic.words(session);
    const [p] = logic.placements(session, hello);
    await logic.create(session, hello, p, logic.plan(session, hello, p, { repeats: 2 }));
    await settle(ctx);
    const names = session.visibleTracks.map((t) => t.name.value);
    expect(names.slice(names.indexOf('Vocal'), names.indexOf('Vocal') + 3)).toEqual(['Vocal', 'Stutter hello', 'Keys']);
  });

  it('lists only the words of the selected audio', async () => {
    const ctx = await connected();
    const { session } = ctx;
    // A second clip of the same recording on another track plays "world," at bar 6.
    const [other] = await session.newTrack({ name: 'Double' });
    await session.insertClip({ trackUid: other.id, sourceUid: 'src1', startTick: 20 * B, stopTick: 22 * B, sourceStartNs: 2.5e9, sourceStopNs: 3.5e9 });
    await settle(ctx);
    await logic.loadClips(session);
    const words = logic.words(session);
    const names = (list) => list.map((w) => w.word);
    expect(names(logic.selectedWords(session, words, { tracks: [], start: 0, stop: 0 }))).toEqual([]);
    expect(names(logic.selectedWords(session, words, { tracks: ['Vocal'], start: 8 * B, stop: 8 * B }))).toEqual(['hello', 'world,']);
    expect(names(logic.selectedWords(session, words, { tracks: [other.id], start: 20 * B, stop: 22 * B }))).toEqual(['world,']);
    // A selection away from any clip on the track still lists that track's words.
    expect(names(logic.selectedWords(session, words, { tracks: [other.id], start: 0, stop: B }))).toEqual(['world,']);
  });

  it('reads a typed slider value, snapped to the step and kept in range', () => {
    const ramp = { min: -36, max: 0, step: 1 };
    expect(logic.sliderValue('-12 dB', ramp)).toBe(-12);
    expect(logic.sliderValue('-12.4', ramp)).toBe(-12);
    expect(logic.sliderValue('-50', ramp)).toBe(-36);
    expect(logic.sliderValue('6', ramp)).toBe(0);
    expect(logic.sliderValue('flat', ramp)).toBeUndefined();
    expect(logic.sliderValue('63%', { min: 5, max: 100, step: 5 })).toBe(65);
    expect(logic.sliderValue('+7 ms', { min: -60, max: 60, step: 1 })).toBe(7);
    expect(logic.sliderValue('2,5', { min: 0, max: 20, step: 0.5 })).toBe(2.5);
  });

  it('finds the selected audio that has no lyrics yet, and not once it is transcribed', async () => {
    const ctx = await connected();
    const { session } = ctx;
    // A new take on another track, never transcribed.
    const [take] = await session.newTrack({ name: 'Take 2' });
    await session.insertClip({ trackUid: take.id, sourceUid: 'src1', startTick: 40 * B, stopTick: 44 * B, sourceStartNs: 10e9, sourceStopNs: 12e9, name: 'Take 2' });
    await settle(ctx);
    await logic.loadClips(session);
    const sel = (tracks, start, stop) => logic.selectedClips(session, { tracks, start, stop });
    expect(sel([], 0, 100 * B)).toEqual([]);
    const vocal = sel(['Vocal'], 8 * B, 8 * B);
    expect(vocal.length).toBe(1);
    expect(logic.untranscribed(session, vocal)).toEqual([]); // "hello world" lies in it
    const fresh = sel([take.id], 41 * B, 41 * B);
    expect(fresh.map((c) => c.name.value)).toEqual(['Take 2']);
    expect(logic.untranscribed(session, fresh).length).toBe(1);
    expect(sel([take.id], 0, B)).toEqual([]); // selection away from the clip

    await session.lyrics.transcribe({ clip: fresh[0] });
    await settle(ctx);
    expect(logic.untranscribed(session, fresh)).toEqual([]);
    const words = logic.words(session);
    expect(logic.selectedWords(session, words, { tracks: [take.id], start: 40 * B, stop: 44 * B }).length).toBeGreaterThan(0);
  });

  describe('Feel: dotted, triplet and swing on LUNA\'s grid (SDK 3.1.3 gridTicks)', () => {
    const starts = (session, feel, repeats, tick = 8 * B) => {
      const [hello] = logic.words(session);
      return logic.plan(session, hello, { tick }, { repeats, grid: '1/16', feel }).map((r) => r.startTick / B);
    };

    it('puts triplet repeats on LUNA\'s triplet lines, ending on the word', async () => {
      const { session } = await connected();
      expect(starts(session, 'triplet', 3)).toEqual([7.5, 7.5 + 1 / 6, 7.5 + 2 / 6].map((x) => Math.round(x * B) / B));
    });

    it('puts dotted repeats on LUNA\'s dotted lines, which start again at the bar', async () => {
      const { session } = await connected();
      // Dotted 1/16 from bar 2 (beat 4): 4, 4.375 ... 7.375, 7.75; the last step is cut at bar 3.
      expect(starts(session, 'dotted', 3)).toEqual([7, 7.375, 7.75]);
    });

    it('swings: every second sixteenth moves to the triplet position', async () => {
      const { session } = await connected();
      expect(starts(session, 'swing', 4)).toEqual([7, 7 + 1 / 3, 7.5, 7 + 5 / 6].map((x) => Math.round(x * B) / B));
    });

    it('keeps the pattern when the word is off the grid, still landing on the word', async () => {
      const { session } = await connected();
      const off = B / 10;
      const on = starts(session, 'swing', 4).map((t) => t * B);
      const shifted = starts(session, 'swing', 4, 8 * B + off).map((t) => t * B);
      expect(shifted).toEqual(on.map((t) => t + off));
      const [hello] = logic.words(session);
      const plan = logic.plan(session, hello, { tick: 8 * B + off }, { repeats: 4, grid: '1/16', feel: 'swing', slicePercent: 100 });
      expect(plan[plan.length - 1].stopTick).toBe(8 * B + off);
    });

    it('straight keeps the even steps, and Accelerate ignores the feel', async () => {
      const { session } = await connected();
      expect(starts(session, 'straight', 4)).toEqual([7, 7.25, 7.5, 7.75]);
      const [hello] = logic.words(session);
      const acc = { accelerate: true, span: '1 beat', fastest: '1/32', curve: 'halving' };
      expect(logic.plan(session, hello, { tick: 8 * B }, { ...acc, feel: 'triplet' })).toEqual(logic.plan(session, hello, { tick: 8 * B }, acc));
    });

    it('refuses a feel that runs past the session start', async () => {
      const { session } = await connected();
      const [hello] = logic.words(session);
      expect(logic.problem(logic.plan(session, hello, { tick: B }, { repeats: 8, grid: '1/8', feel: 'dotted' }))).toMatch(/before the session start/);
    });

    it('maps LUNA\'s grid modifier to a feel', () => {
      expect(Object.keys(logic.FEEL_FOR_MODIFIER).map((m) => logic.FEEL_FOR_MODIFIER[m])).toEqual(['straight', 'dotted', 'triplet', 'swing']);
    });
  });

  describe('clean slices on a warped vocal (SDK 3.1.3 copyRange)', () => {
    // Warp the vocal: a marker pins clip tick 4B (timeline 8B, 4 s) to 1.6 s of the source, so
    // the first 1.6 s plays over 2 s and the rest (16.4 s of source) over 16 s.
    const warp = async (ctx) => {
      const clip = ctx.session.playlistFor(ctx.session.tracks.byId('Vocal')).clips.items[0];
      await clip.warps.load();
      await clip.warps.set({ start: 4 * B, sourceStart: 1.6e9 });
      await settle(ctx);
      await clip.warps.reload();
      await logic.loadClips(ctx.session);
      return clip;
    };

    it('places a word where the warped clip plays it', async () => {
      const ctx = await connected();
      const clip = await warp(ctx);
      const tl = ctx.session.musical.timeline;
      expect(logic.isWarped(tl, clip)).toBe(true);
      const [hello] = logic.words(ctx.session);
      const [p] = logic.placements(ctx.session, hello);
      expect(p.tick).toBe(Math.round(tl.tickAtSeconds(4 + (0.4 / 16.4) * 16)));
      // The SDK's own mapping through the markers agrees.
      const { sourceStartNs } = await clip.sourceRangeAt(p.tick, p.tick + B);
      expect(Math.abs(sourceStartNs - 2e9)).toBeLessThan(1e6);
    });

    it('an unwarped vocal is not treated as warped', async () => {
      const { session } = await connected();
      const clip = session.playlistFor(session.tracks.byId('Vocal')).clips.items[0];
      expect(logic.isWarped(session.musical.timeline, clip)).toBe(false);
    });

    it('copies each slice with LUNA\'s copy, renames it, and adds gains and fades after', async () => {
      const ctx = await connected({ holdBatchPushes: true });
      const { engine, session } = ctx;
      const vocal = await warp(ctx);
      const [hello] = logic.words(session);
      const [p] = logic.placements(session, hello);
      const plan = logic.plan(session, hello, p, { repeats: 3, grid: '1/16', slicePercent: 50, rampDb: -6 });
      const copies = [];
      const real = Luna.CompiledClip.prototype.copyRange;
      Luna.CompiledClip.prototype.copyRange = function (...a) { copies.push(a); return real.apply(this, a); };
      const before = engine.transactions.length;
      let track;
      try {
        track = await logic.create(session, hello, p, plan, { fadeMs: 4 });
      } finally {
        Luna.CompiledClip.prototype.copyRange = real;
      }
      await settle(ctx);
      expect(engine.transactionsOpen('abc')).toBe(0);
      // The track alone, one copy per repeat (each its own step), then names, gains and fades.
      expect(engine.transactions.slice(before)).toEqual(Array(5).fill(['begin', 'commit']).flat());
      expect(copies.map(([from, to, o]) => [from, to - from, o.toTick, o.trackUid])).toEqual(plan.map((r) => [p.tick, r.stopTick - r.startTick, r.startTick, track.id]));
      const lane = session.playlistFor(track);
      await lane.clips.load();
      await lane.clips.membersReady();
      await settle(ctx);
      const clips = [...lane.clips.items].sort((a, b) => a.start.value - b.start.value);
      expect(clips.map((c) => c.name.value)).toEqual(['Stutter hello 1', 'Stutter hello 2', 'Stutter hello 3']);
      expect(clips.map((c) => c.gain.value)).toEqual([-6, -3, 0]);
      const want = await vocal.sourceRangeAt(p.tick, p.tick + (plan[0].stopTick - plan[0].startTick));
      for (const c of clips) expect(c.sourceStart.value).toBe(want.sourceStartNs);
      await lane.compiledClips.load();
      await settle(ctx);
      expect(lane.compiledClips.inOrder().every((s) => s.fadeIn.value && s.fadeOut.value)).toBe(true);
      // The copies play the word too, but stay off the word list's placements.
      await logic.loadClips(session);
      expect(logic.placements(session, hello).map((x) => x.track.id)).toEqual(['Vocal']);
    });

    it('removes the half-made track and unlocks LUNA when a copy stalls', async () => {
      const ctx = await connected({ holdBatchPushes: true });
      const { engine, session } = ctx;
      await warp(ctx);
      const [hello] = logic.words(session);
      const [p] = logic.placements(session, hello);
      const plan = logic.plan(session, hello, p, { repeats: 3 });
      const real = Luna.CompiledClip.prototype.copyRange;
      let calls = 0;
      Luna.CompiledClip.prototype.copyRange = function (...a) { return ++calls === 2 ? new Promise(() => {}) : real.apply(this, a); };
      try {
        await expect(logic.create(session, hello, p, plan, { deadlineMs: 200 })).rejects.toThrow(/LUNA did not answer/);
      } finally {
        Luna.CompiledClip.prototype.copyRange = real;
      }
      await settle(ctx);
      expect(engine.transactionsOpen('abc')).toBe(0);
      expect(session.tracks.items.some((t) => /^Stutter/.test(t.name.value ?? ''))).toBe(false);
    });

    it('caps the repeats on a warped vocal so Try Another can always reach back', async () => {
      const plan = Array.from({ length: logic.MAX_WARPED_REPEATS + 1 }, (_, i) => ({ startTick: i, stopTick: i + 1 }));
      expect(logic.problem(plan)).toBe('');
      expect(logic.problem(plan, { warped: true })).toMatch(/at most 48/);
    });
  });

  describe('Try Another (SDK 3.1.3 undo history)', () => {
    // The mock lists undo entries but does not record one for a batch; LUNA does. These tests
    // add the entry LUNA would add when the stutter lands.
    const built = async (ctx, entry = 'Lyric Stutter "hello"') => {
      const { engine, session } = ctx;
      const earlier = engine.addUndoEntry('abc', 'Earlier edit');
      await settle(ctx);
      const [hello] = logic.words(session);
      const [p] = logic.placements(session, hello);
      const realCreate = logic.create;
      logic.create = async (...a) => { const t = await realCreate(...a); engine.addUndoEntry('abc', entry); return t; };
      try {
        const out = await logic.build(session, hello, p, logic.plan(session, hello, p, { repeats: 2 }), { entrySettleMs: 0 });
        await settle(ctx);
        return { ...out, earlier, hello, p };
      } finally {
        logic.create = realCreate;
      }
    };

    it('notes the undo entries before and after the stutter', async () => {
      const ctx = await connected();
      const { record, earlier, track } = await built(ctx);
      expect(record.beforeUid).toBe(earlier);
      expect(record.afterUid).not.toBe(earlier);
      expect(record.afterUid).toBe(ctx.session.undoUid.value);
      expect(record.trackId).toBe(track.id);
      expect(logic.tryAnotherProblem(ctx.session, record)).toBe('');
    });

    it('undoes back to just before the stutter, and its track is gone', async () => {
      const ctx = await connected();
      const { session } = ctx;
      const { record } = await built(ctx);
      await logic.undoLast(session, record);
      await settle(ctx);
      expect(session.undoUid.value).toBe(record.beforeUid);
      expect(session.tracks.byId(record.trackId)).toBeUndefined();
      // Going again is refused: the newest entry is no longer the stutter's.
      expect(logic.tryAnotherProblem(session, record)).toMatch(/edited after/);
    });

    it('is off once something else was edited after the stutter', async () => {
      const ctx = await connected();
      const { record } = await built(ctx);
      ctx.engine.addUndoEntry('abc', 'Volume Change');
      await settle(ctx);
      expect(logic.tryAnotherProblem(ctx.session, record)).toMatch(/edited after/);
      await expect(logic.undoLast(ctx.session, record)).rejects.toThrow(/edited after/);
      expect(ctx.session.tracks.byId(record.trackId)).toBeDefined();
    });

    it('is off in another session, or before any stutter', async () => {
      const ctx = await connected();
      const { record } = await built(ctx);
      expect(logic.tryAnotherProblem(ctx.session, undefined)).toMatch(/Create a stutter first/);
      expect(logic.tryAnotherProblem(ctx.session, { ...record, sessionUid: 'other' })).toMatch(/Create a stutter first/);
    });

    it('varies the stutter the same way for the same attempt, within the sliders\' ranges', () => {
      const base = { ...logic.DEFAULTS, repeats: 4, slicePercent: 75, rampDb: -18, feel: 'triplet' };
      const a = logic.variation(base, 1);
      expect(logic.variation(base, 1)).toEqual(a);
      const seen = new Set();
      for (let n = 1; n <= 12; n++) {
        const v = logic.variation(base, n);
        expect(v.repeats).toBeGreaterThanOrEqual(1);
        expect(v.repeats).toBeLessThanOrEqual(16);
        expect(v.slicePercent).toBeGreaterThanOrEqual(20);
        expect(v.slicePercent).toBeLessThanOrEqual(100);
        expect(v.rampDb).toBeGreaterThanOrEqual(-36);
        expect(v.rampDb).toBeLessThanOrEqual(0);
        expect([v.grid, v.feel]).toEqual([base.grid, base.feel]);
        seen.add(logic.describe(v));
      }
      expect(seen.size).toBeGreaterThan(4);
      const acc = logic.variation({ ...base, accelerate: true, curve: 'halving' }, 1);
      expect(acc.curve).toBe('smooth');
      expect(logic.describe(acc)).toMatch(/^smooth curve/);
    });
  });

  it('notes every batch outside LUNA while it is open, also when it is aborted', async () => {
    const ctx = await connected({ holdBatchPushes: true });
    const { session } = ctx;
    const log = [];
    logic.journal = { begin: async (s, name) => log.push(['begin', s.id, name]), end: async (s) => log.push(['end', s.id]) };
    try {
      await logic.guardedTransaction(session, 'ok', async () => undefined);
      await expect(logic.guardedTransaction(session, 'stalls', () => new Promise(() => {}), 100)).rejects.toThrow(/did not answer/);
    } finally {
      logic.journal = undefined;
    }
    expect(log).toEqual([['begin', 'abc', 'ok'], ['end', 'abc'], ['begin', 'abc', 'stalls'], ['end', 'abc']]);
    expect(ctx.engine.transactionsOpen('abc')).toBe(0);
  });

  describe('Undo All', () => {
    const made = async (ctx) => {
      const { engine, session } = ctx;
      engine.addUndoEntry('abc', 'Earlier edit');
      await settle(ctx);
      const [hello] = logic.words(session);
      const [p] = logic.placements(session, hello);
      const realCreate = logic.create;
      logic.create = async (...a) => { const t = await realCreate(...a); engine.addUndoEntry('abc', 'Lyric Stutter "hello"'); return t; };
      try {
        const out = await logic.build(session, hello, p, logic.plan(session, hello, p, { repeats: 2 }), { entrySettleMs: 0 });
        await settle(ctx);
        return out;
      } finally {
        logic.create = realCreate;
      }
    };

    it('steps back through the undo history while the stutter is the newest edit', async () => {
      const ctx = await connected();
      const { record } = await made(ctx);
      expect(logic.undoAllProblem(ctx.session, record)).toBe('');
      expect(await logic.undoAll(ctx.session, record)).toBe('undone');
      await settle(ctx);
      expect(ctx.session.undoUid.value).toBe(record.beforeUid);
      expect(ctx.session.tracks.byId(record.trackId)).toBeUndefined();
      expect(logic.undoAllProblem(ctx.session, record)).toMatch(/already gone/);
    });

    it('deletes only the stutter track, keeping a later edit, once the user edited since', async () => {
      const ctx = await connected();
      const { record } = await made(ctx);
      const later = ctx.engine.addUndoEntry('abc', 'Volume Change');
      await settle(ctx);
      expect(await logic.undoAll(ctx.session, record)).toBe('deleted');
      await settle(ctx);
      expect(ctx.session.tracks.byId(record.trackId)).toBeUndefined();
      expect(ctx.session.tracks.byId('Vocal')).toBeDefined();
      // No undo was sent: the later edit is still in the history, not undone.
      expect(ctx.session.undoHistory.byId(later)?.state.value).not.toBe('redo');
    });

    it('has nothing to do before any stutter', async () => {
      const { session } = await connected();
      expect(logic.undoAllProblem(session, null)).toMatch(/Nothing to undo/);
      await expect(logic.undoAll(session, null)).rejects.toThrow(/Nothing to undo/);
    });

    it('keeps the last stutter in the session, outside the undo history', async () => {
      const ctx = await connected();
      const { session } = ctx;
      expect(await logic.recall(session)).toBeUndefined();
      const before = session.undoUid.value;
      await logic.remember(session, { record: { trackId: 't1' }, attempt: 0 });
      await logic.remember(session, { record: { trackId: 't2' }, attempt: 1 });
      await settle(ctx);
      expect(await logic.recall(session)).toEqual({ record: { trackId: 't2' }, attempt: 1 });
      expect(session.undoUid.value).toBe(before);
      await logic.remember(session, null);
      await settle(ctx);
      expect(await logic.recall(session)).toBeUndefined();
    });
  });
});
