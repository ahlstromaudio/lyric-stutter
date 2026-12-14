// A demo session for `ua-builder probe --mock tests/mock-fixture.js` and `?engine=mock`:
// a lead vocal clip with two transcribed lines, at 120 BPM.
globalThis.LunaMockSetup = (engine) => {
  const B = 96e9; // ticks per beat
  engine.addSession('abc', { name: 'Demo Song', tracks: ['Lead Vocal', 'Drums'], packageUid: 'pkg_abc' });
  engine.addSource('pkg_abc', 'vox', { name: 'Lead Vocal_01.wav', stemFormat: 'mono', lengthNs: 30e9 });
  const track = '/sessions/abc/tracks/Lead Vocal';
  const pl = engine.value(track, 'playlist_uid');
  engine.addNode(`/sessions/abc/playlists/${pl}/clips/c1`, { properties: {
    uid: 'c1', name: 'Lead Vocal_01', start: 8 * B, stop: 64 * B, layer: 0, gain: 0, bypass: false, mute: false,
    source_uid: 'vox', source_start: 0, source_stop: 28e9, clip_type: 0, midi_source_start: 0 } });
  const line = (at, text, words) => {
    let t = 0;
    engine.addLyric('abc', { location: at, length: 3e9, text, sourceUid: 'vox', words: words.map(([w, len, gap = 60e6]) => { const o = { word: w, offset: t, length: len }; t += len + gap; return o; }) });
  };
  line(4e9, 'Hold on to the light', [['Hold', 300e6], ['on', 220e6], ['to', 150e6], ['the', 140e6], ['light', 650e6]]);
  line(8e9, 'We keep running into morning', [['We', 200e6], ['keep', 280e6], ['running', 420e6], ['into', 260e6], ['morning', 750e6]]);
  engine.setValue('/sessions/abc/contexts/main', 'last_selected_track', 'Lead Vocal');
  // The vocal clip selected, as clicking it in LUNA's timeline does.
  engine.setValue('/sessions/abc/contexts/main', 'selection_tracks', ['Lead Vocal']);
  engine.setValue('/sessions/abc/contexts/main', 'selection_start', 8 * B);
  engine.setValue('/sessions/abc/contexts/main', 'selection_stop', 64 * B);
};
