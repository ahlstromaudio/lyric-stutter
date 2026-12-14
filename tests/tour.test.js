// The first-run tutorial's "seen" flag (tour.js). The overlay itself is DOM-only and is
// checked in a browser; here: where "seen" is kept and when the tour shows.
import { describe, expect, it } from 'vitest';
import { Luna } from '@uaudio/luna-builder-sdk';

await import('../tour.js');
const T = globalThis.AddOnTour;

const memoryLocal = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
};

describe('tutorial seen flag', () => {
  it('is unseen on a fresh computer, seen after the tour closes', async () => {
    const engine = new Luna.MockEngine();
    const luna = await Luna.connect({ port_: engine.port() });
    const prefs = luna.preferences.context('com.test.add-on');
    const store = T.seenStore(prefs, 'com.test.add-on', memoryLocal());
    expect(await T.hasSeen(store)).toBe(false);
    await T.markSeen(store);
    expect(await T.hasSeen(store)).toBe(true);
    // Kept in LUNA's preferences under the Add On's own context, so a new page sees it too.
    const again = T.seenStore(luna.preferences.context('com.test.add-on'), 'com.test.add-on', memoryLocal());
    expect(await T.hasSeen(again)).toBe(true);
    expect(await prefs.get(T.KEY)).toBe(T.VERSION);
  });

  it('falls back to localStorage when LUNA preferences fail', async () => {
    const broken = { get: async () => { throw new Error('no'); }, set: async () => { throw new Error('no'); } };
    const local = memoryLocal();
    const store = T.seenStore(broken, 'x', local);
    expect(await T.hasSeen(store)).toBe(false);
    await T.markSeen(store);
    expect(await T.hasSeen(store)).toBe(true);
    expect(local.m.get('x.tutorialSeen')).toBe(String(T.VERSION));
  });

  it('shows again when the tour version is bumped past what was seen', async () => {
    const store = T.seenStore(undefined, 'y', memoryLocal());
    await store.set(T.VERSION - 1);
    expect(await T.hasSeen(store)).toBe(false);
  });
});
