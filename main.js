// Lyric Stutter: DOM wiring. Connects to LUNA, lists the transcribed words of the focused
// session, follows LUNA's timeline selection to pick one, previews the repeats, and writes them.

const $ = (id) => document.getElementById(id);
let luna;
let session;
let words = [];
let picked; // { word, placement }
let follow = true;
let showAll = false; // false: list only the words of the audio selected in LUNA
let busy = false;
let sessionOffs = [];
const opts = { ...AddOnLogic.DEFAULTS };
let feelChosen = false; // until the user picks a Feel, it follows LUNA's grid modifier
let prefs; // this Add On's LUNA preference context: survives the window closing
// Try Another: the last stutter's undo record, the settings it varies, and how many tries so far.
let last = null; // { record, base, attempt }

const say = (text, err = false) => { $('status').textContent = text; $('status').classList.toggle('err', err); };
const off = (list) => { for (const u of list.splice(0)) u(); };
const run = (p) => Promise.resolve(p).catch((e) => say(e.message ?? String(e), true));
const ms = (ns) => `${Math.round(ns / 1e6)} ms`;

// ---------- word list ----------

function renderWords() {
  renderTranscribe();
  const box = $('words');
  if (!session) { box.innerHTML = '<div class="empty">Open a session in LUNA.</div>'; return; }
  if (!words.length) {
    const ruler = AddOnLogic.onlyRulerLyrics(session);
    box.innerHTML = `<div class="empty"><div>${ruler
      ? 'This session only has lyrics typed on the ruler, which have no word timing.'
      : 'No transcribed lyrics in this session yet.'} Select the vocal audio in LUNA and press Transcribe Lyrics to get word timing.</div></div>`;
    return;
  }
  const shown = showAll ? words : AddOnLogic.selectedWords(session, words, selection());
  if (!shown.length) {
    box.innerHTML = '<div class="empty">Select the vocal audio in LUNA to see its lyrics, or press All lyrics.</div>';
    return;
  }
  const q = $('filter').value.trim().toLowerCase();
  const byLine = new Map();
  for (const w of shown) {
    if (q && !w.word.toLowerCase().includes(q)) continue;
    if (!byLine.has(w.lineId)) byLine.set(w.lineId, []);
    byLine.get(w.lineId).push(w);
  }
  box.replaceChildren(...[...byLine.values()].map((list) => {
    const row = document.createElement('div');
    row.className = 'line';
    for (const w of list) {
      const b = document.createElement('button');
      b.className = 'w';
      b.textContent = w.word;
      const placed = AddOnLogic.placements(session, w).length > 0;
      b.classList.toggle('unplaced', !placed);
      b.title = placed ? `${ms(w.lengthNs)} long` : 'Not on the timeline: no clip plays this part of the recording';
      b.setAttribute('aria-pressed', String(picked?.word.key === w.key));
      b.onclick = () => {
        pick(w);
        // Move LUNA's playhead to the word (the loop range stays as it is).
        if (picked?.word.key === w.key) run(session.transport.setPlayStart(picked.placement.tick));
      };
      row.appendChild(b);
    }
    return row;
  }));
  if (!byLine.size) box.innerHTML = '<div class="empty">No word matches.</div>';
}

function pick(word, placement) {
  placement ??= AddOnLogic.placements(session, word)[0];
  picked = placement ? { word, placement } : undefined;
  if (!placement) say(`"${word.word}" isn't on the timeline: no clip plays that part of the recording.`, true);
  else say('');
  renderWords();
  renderPanel();
  $('words').querySelector('.w[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
}

// ---------- controls and preview ----------

// A number readout, unless the user is typing into it.
function showOut(id, text) {
  if (!$(id).querySelector('input')) $(id).textContent = text;
}

function renderPanel() {
  const tl = session?.musical.timeline;
  showOut('repeatsOut', opts.repeats);
  showOut('nudgeOut', `${opts.nudgeMs > 0 ? '+' : ''}${opts.nudgeMs} ms`);
  showOut('rampOut', opts.rampDb === 0 ? 'flat' : `${opts.rampDb} dB`);
  showOut('fadeOut', opts.fadeMs ? `${opts.fadeMs} ms` : 'off');
  for (const [seg, key] of [['gridSeg', 'grid'], ['feelSeg', 'feel'], ['spanSeg', 'span'], ['fastestSeg', 'fastest'], ['curveSeg', 'curve']]) {
    for (const b of $(seg).children) b.setAttribute('aria-pressed', String(b.dataset.value === opts[key]));
  }
  $('accel').setAttribute('aria-pressed', String(opts.accelerate));
  $('panel').classList.toggle('accelerating', opts.accelerate);

  if (!picked || !tl) {
    $('word').textContent = '—';
    $('where').textContent = 'Pick a word above, or select it in LUNA.';
    showOut('sliceOut', `${opts.slicePercent}%`);
    $('preview').innerHTML = '';
    $('create').disabled = true;
    $('show').disabled = true;
    renderAgain();
    return;
  }
  const { word, placement } = picked;
  const warped = AddOnLogic.isWarped(tl, placement.clip);
  $('word').textContent = word.word;
  $('where').textContent = `bar ${barBeat(tl, placement.tick)} on ${placement.track.name.value ?? 'track'}${warped ? ' (warped)' : ''} · "${word.lineText}"`;
  $('where').title = warped ? 'This clip is warped or stretched: each repeat is copied with its stretch, so slices stay clean (one undo step per repeat).' : '';
  const plan = AddOnLogic.plan(session, word, placement, opts);
  const lens = plan.map((r) => r.sourceStopNs - r.sourceStartNs);
  const lo = Math.min(...lens);
  const hi = Math.max(...lens);
  showOut('sliceOut', `${opts.slicePercent}%`);
  $('sliceOut').title = lo === hi ? `${ms(lo)} per repeat` : `${ms(hi)} down to ${ms(lo)} per repeat`;
  const problem = AddOnLogic.problem(plan, { warped });
  $('create').disabled = busy || !!problem;
  renderAgain();
  $('show').disabled = false;
  if (problem) say(problem, true);
  else if ($('status').classList.contains('err')) say('');
  drawPreview(plan, word, placement);
}

// The repeats, then the word itself, on a strip scaled to fit both. Grid lines every step.
function drawPreview(plan, word, placement) {
  const tl = session.musical.timeline;
  const wordEnd = AddOnLogic.tickForSourceNs(tl, placement.clip, word.startNs + word.lengthNs);
  const from = plan[0].startTick;
  const span = Math.max(1, wordEnd - from);
  const W = 400;
  const pad = 6;
  const x = (t) => pad + ((t - from) / span) * (W - 2 * pad);
  const step = AddOnLogic.gridTicks(opts.grid);
  let svg = '';
  if (opts.accelerate || opts.feel !== 'straight') for (const r of plan) svg += `<line x1="${x(r.startTick)}" x2="${x(r.startTick)}" y1="0" y2="54" stroke="#2a2d30"/>`;
  else for (let t = placement.tick; t >= from - 1; t -= step) svg += `<line x1="${x(t)}" x2="${x(t)}" y1="0" y2="54" stroke="#2a2d30"/>`;
  for (const r of plan) {
    const op = Math.pow(10, r.gainDb / 20) * 0.85 + 0.15;
    svg += `<rect x="${x(r.startTick)}" y="14" width="${Math.max(1.5, x(r.stopTick) - x(r.startTick))}" height="26" rx="2" fill="#FFBB00" fill-opacity="${op.toFixed(2)}"/>`;
  }
  svg += `<rect x="${x(placement.tick)}" y="10" width="${x(wordEnd) - x(placement.tick)}" height="34" rx="2" fill="#4f8fd6" fill-opacity=".85"/>`;
  svg += `<text x="${x(placement.tick) + 4}" y="31" font-size="11" fill="#fff" font-family="system-ui">${escapeXml(word.word)}</text>`;
  $('preview').innerHTML = svg;
}

const barBeat = (tl, tick) => { const b = tl.barBeat(tick); return `${b.bar}.${b.beat}`; };
const escapeXml = (s) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

function wireControls() {
  const seg = (id, key, choices, label = (c) => c) => {
    for (const c of choices) {
      const b = document.createElement('button');
      b.textContent = label(c);
      b.dataset.value = c;
      b.onclick = () => { opts[key] = c; userChanged(); renderPanel(); };
      $(id).appendChild(b);
    }
  };
  seg('gridSeg', 'grid', Object.keys(AddOnLogic.GRIDS));
  seg('feelSeg', 'feel', Object.keys(AddOnLogic.FEELS), (c) => c[0].toUpperCase() + c.slice(1));
  $('feelSeg').addEventListener('click', () => { feelChosen = true; });
  seg('spanSeg', 'span', Object.keys(AddOnLogic.SPANS));
  seg('fastestSeg', 'fastest', Object.keys(AddOnLogic.FASTEST));
  seg('curveSeg', 'curve', Object.keys(AddOnLogic.CURVES), (c) => c[0].toUpperCase() + c.slice(1));
  // Sliders: drag as usual; Cmd+click (Ctrl+click on Windows) or double-click resets to the
  // default; click the number on the right to type a value.
  const bind = (id, key) => {
    const slider = $(id);
    const out = $(`${id}Out`);
    const setTo = (v) => { opts[key] = v; slider.value = v; userChanged(); renderPanel(); };
    slider.value = opts[key];
    slider.oninput = () => setTo(Number(slider.value));
    slider.addEventListener('pointerdown', (e) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      e.preventDefault(); // no drag: just reset
      setTo(AddOnLogic.DEFAULTS[key]);
    });
    slider.addEventListener('dblclick', () => setTo(AddOnLogic.DEFAULTS[key]));
    out.tabIndex = 0;
    out.title = 'Click to type a value';
    const edit = () => {
      if (out.querySelector('input')) return;
      const box = document.createElement('input');
      box.type = 'text';
      box.inputMode = 'decimal';
      box.value = String(opts[key]);
      box.className = 'typed';
      box.setAttribute('aria-label', `${slider.labels?.[0]?.textContent ?? key} value`);
      let done = false;
      const finish = (commit) => {
        if (done) return;
        done = true;
        const v = commit ? AddOnLogic.sliderValue(box.value, { min: Number(slider.min), max: Number(slider.max), step: Number(slider.step) || 1 }) : undefined;
        box.remove();
        if (v !== undefined) setTo(v);
        else renderPanel();
      };
      box.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); out.focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); out.focus(); }
      };
      box.onblur = () => finish(true);
      out.textContent = '';
      out.appendChild(box);
      box.focus();
      box.select();
    };
    out.onclick = edit;
    out.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); edit(); } };
  };
  bind('repeats', 'repeats');
  bind('slice', 'slicePercent');
  bind('nudge', 'nudgeMs');
  bind('ramp', 'rampDb');
  bind('fade', 'fadeMs');
  $('accel').onclick = () => { opts.accelerate = !opts.accelerate; userChanged(); renderPanel(); };
  $('again').onclick = () => run(tryAnother());
  $('undoAll').onclick = () => run(undoAll());
  $('filter').oninput = renderWords;
  $('all').onclick = () => {
    showAll = !showAll;
    $('all').setAttribute('aria-pressed', String(showAll));
    renderWords();
  };
  $('follow').onclick = () => {
    follow = !follow;
    $('follow').setAttribute('aria-pressed', String(follow));
    if (follow) followSelection();
  };
  $('show').onclick = () => picked && run(session.context.reveal(picked.placement.tick));
  $('create').onclick = () => run(create());
  $('transcribe').onclick = () => run(transcribe());
  $('unlock').onclick = () => session && run(unlock());
}

// ---------- actions ----------

/** Busy while writing: pauses refresh() (no reads while LUNA holds an edit open) and shows the keep-open note. */
async function writing(fn) {
  if (busy) return;
  busy = true;
  $('unlock').hidden = true;
  $('busyNote').hidden = false;
  renderPanel();
  try {
    return await fn();
  } catch (e) {
    // The transaction was aborted; if LUNA still seems stuck, the button ends whatever edit
    // it is holding open.
    $('unlock').hidden = false;
    throw e;
  } finally {
    busy = false;
    $('busyNote').hidden = true;
    renderPanel();
    if (refreshWanted) run(refresh());
  }
}

/** Write the stutter for the picked word with `settings`, noting it for Try Another. */
async function build(settings) {
  const { word, placement } = picked;
  const plan = AddOnLogic.plan(session, word, placement, settings);
  const { track, record } = await AddOnLogic.build(session, word, placement, plan, settings);
  return { track, record, plan, word };
}

function create() {
  if (!picked) return;
  return writing(async () => {
    say('Writing the stutter…');
    const { track, record, plan, word } = await build(opts);
    await remember({ record, base: { ...opts }, attempt: 0 });
    say(`Made "${track.name.value ?? 'Stutter'}": ${plan.length} repeats into "${word.word}". Not quite it? Try Another.`);
  });
}

/** A control changed by hand: Try Another now varies the new settings. */
function userChanged() {
  if (last && !busy) { last.base = null; last.attempt = 0; }
}

/** Keep the last stutter's record, here and in the session (LUNA 3.1.3 unloads a closed window). */
async function remember(value) {
  last = value;
  renderAgain();
  await AddOnLogic.remember(session, value).catch(() => undefined);
}

function renderAgain() {
  const btn = $('again');
  const mine = !!last && !!session && last.record.sessionUid === session.id;
  btn.hidden = !mine;
  if (mine) {
    const why = AddOnLogic.tryAnotherProblem(session, last.record);
    btn.disabled = busy || !!why;
    btn.title = why || 'Undo the last stutter and make a new variation of it';
  }
  const undo = $('undoAll');
  const why = session ? AddOnLogic.undoAllProblem(session, mine ? last.record : null) : 'Open a session in LUNA.';
  undo.disabled = busy || !!why;
  undo.title = why || 'Remove the last stutter: its track, clips, gains and fades';
}

/**
 * Remove everything the last stutter made, in one click: one step back through LUNA's undo
 * history while it is the newest edit, else its track is deleted and later edits stay.
 */
function undoAll() {
  if (!last) return;
  return writing(async () => {
    const name = last.record.trackName || 'the stutter';
    const how = await AddOnLogic.undoAll(session, last.record);
    await remember(null);
    say(how === 'undone' ? `Undid "${name}".` : `Removed "${name}". Your edits since then are kept.`);
  });
}

/**
 * Undo the last stutter back through LUNA's undo history, then build a new variation of it:
 * same word, grid and feel, a nearby repeat count (or curve), slice length and build-up.
 */
function tryAnother() {
  if (!last) return;
  return writing(async () => {
    const { record } = last;
    const word = words.find((w) => w.key === record.wordKey);
    const placement = word && AddOnLogic.placements(session, word).find((p) => p.track.id === record.vocalTrackId && p.clip.id === record.vocalClipId);
    if (!placement) throw new Error("The last stutter's word is no longer on the timeline, so there is nothing to try again.");
    say('Undoing the last stutter…');
    await AddOnLogic.undoLast(session, record);
    await AddOnLogic.loadClips(session);
    picked = { word, placement: AddOnLogic.placements(session, word).find((p) => p.track.id === record.vocalTrackId && p.clip.id === record.vocalClipId) ?? placement };
    const base = last.base ?? { ...opts };
    const attempt = last.attempt + 1;
    Object.assign(opts, AddOnLogic.variation(base, attempt));
    syncSliders();
    say(`Writing take ${attempt + 1}…`);
    const { track, record: next } = await build(opts);
    await remember({ record: next, base, attempt });
    say(`Take ${attempt + 1}: ${AddOnLogic.describe(opts)} on "${track.name.value ?? 'Stutter'}". Try Another again, or keep it.`);
  });
}

function syncSliders() {
  for (const [id, key] of [['repeats', 'repeats'], ['slice', 'slicePercent'], ['nudge', 'nudgeMs'], ['ramp', 'rampDb'], ['fade', 'fadeMs']]) $(id).value = opts[key];
}

async function unlock() {
  const ended = await session.abortTransaction();
  $('unlock').hidden = true;
  say(ended ? 'Ended the edit LUNA was holding open. LUNA should respond again.' : 'LUNA had no edit held open.');
  await refresh();
}

// ---------- transcription ----------

const tried = new Set(); // clips transcribed this session that turned out to have no lyrics
let transcribing = false;

/** What "Transcribe Lyrics" would act on: the selected audio's clips that have no lyrics yet. */
function toTranscribe() {
  if (!session) return [];
  return AddOnLogic.untranscribed(session, AddOnLogic.selectedClips(session, selection())).filter((c) => !tried.has(c.id));
}

function renderTranscribe() {
  const clips = transcribing ? [] : toTranscribe();
  $('transcribeBar').hidden = transcribing ? false : clips.length === 0;
  if (transcribing) return;
  $('transcribe').disabled = busy;
  $('transcribeNote').textContent = clips.length === 1
    ? `"${clips[0].name.value ?? 'This clip'}" has no lyrics yet.`
    : `${clips.length} selected clips have no lyrics yet.`;
}

async function transcribe() {
  const clips = toTranscribe();
  if (!clips.length || transcribing) return;
  transcribing = true;
  $('transcribe').disabled = true;
  try {
    for (const [i, clip] of clips.entries()) {
      const what = clips.length > 1 ? ` clip ${i + 1} of ${clips.length}` : '';
      $('transcribeNote').textContent = `Transcribing${what}…`;
      const job = session.lyrics.transcribe({ clip });
      const off = job.progress.onChange(() => {
        $('transcribeNote').textContent = `Transcribing${what}… ${Math.round((job.progress.value ?? 0) * 100)}%`;
      });
      try {
        const result = await job;
        if (result.empty) tried.add(clip.id); // nothing sung: don't offer it again
      } finally {
        off();
      }
    }
    say('');
  } finally {
    transcribing = false;
    await refresh();
    renderTranscribe();
  }
}

// ---------- following LUNA ----------

function selection() {
  const c = session.context;
  return { tracks: c.selectionTracks.value ?? [], start: c.selectionStart.value ?? null, stop: c.selectionStop.value ?? null };
}

let selectionQueued = false;
function selectionChanged() { // the three selection props change together: redraw once
  if (selectionQueued) return;
  selectionQueued = true;
  queueMicrotask(() => {
    selectionQueued = false;
    if (busy || !session) return;
    if (!showAll) renderWords();
    else renderTranscribe();
    followSelection();
  });
}

function followSelection() {
  if (busy || !follow || !session || !words.length) return;
  const tick = session.context.selectionStart.value;
  if (tick == null) return;
  const hit = AddOnLogic.wordAtTick(session, words, tick, session.context.selectionTracks.value ?? undefined);
  if (hit && hit.word.key !== picked?.word.key) pick(hit.word, hit.placement);
}

let refreshQueued = false;
let refreshWanted = false; // a change arrived while create() was writing
let watchedLanes = new Set();
async function refresh() {
  if (busy) { refreshWanted = true; return; }
  refreshWanted = false;
  if (refreshQueued) return;
  refreshQueued = true;
  await new Promise((r) => setTimeout(r, 50)); // coalesce bursts of lyric and clip changes
  refreshQueued = false;
  await AddOnLogic.loadClips(session);
  for (const track of session.tracks.items) { // redraw when a vocal clip moves or is trimmed
    const lane = session.playlistFor(track);
    if (lane && !watchedLanes.has(lane)) { watchedLanes.add(lane); sessionOffs.push(lane.clips.onChange(() => run(refresh()))); }
  }
  words = AddOnLogic.words(session);
  if (picked) {
    const again = words.find((w) => w.key === picked.word.key);
    const placement = again && AddOnLogic.placements(session, again).find((p) => p.track.id === picked.placement.track.id && p.clip.id === picked.placement.clip.id);
    picked = placement ? { word: again, placement } : undefined;
  }
  renderWords();
  renderPanel();
  followSelection();
}

async function bindSession() {
  off(sessionOffs);
  watchedLanes = new Set();
  session = luna.sessions.current();
  picked = undefined;
  if (!session) { words = []; renderWords(); renderPanel(); say('no session open'); return; }
  await session.ready();
  await session.musical.ready();
  await session.lyrics.load();
  await recoverOpenEdit();
  await session.undoHistory.load().catch(() => undefined);
  sessionOffs.push(session.undoUid.onChange(() => renderAgain()));
  const saved = await AddOnLogic.recall(session).catch(() => undefined);
  last = saved?.record?.sessionUid === session.id ? saved : null;
  // Feel starts as LUNA's grid modifier (dotted, triplet, swing), until picked here.
  const followGrid = () => {
    const feel = AddOnLogic.FEEL_FOR_MODIFIER[session.context.gridModifier?.value];
    if (!feelChosen && feel && feel !== opts.feel) { opts.feel = feel; renderPanel(); }
  };
  if (session.context.gridModifier) { followGrid(); sessionOffs.push(session.context.gridModifier.onChange(followGrid)); }
  sessionOffs.push(session.lyrics.onChange(() => run(refresh())));
  sessionOffs.push(session.tracks.onChange(() => run(refresh())));
  sessionOffs.push(session.musical.timeline.onChange(() => renderPanel()));
  for (const prop of [session.context.selectionStart, session.context.selectionStop, session.context.selectionTracks]) {
    sessionOffs.push(prop.onChange(selectionChanged));
  }
  say('');
  await refresh();
}

/**
 * LUNA 3.1.3 unloads a closed window at once, and LUNA keeps a batch transaction open after the
 * page that began it is gone. Each batch is noted in a preference while it is open (see
 * AddOnLogic.journal); one still noted when the window opens again was cut off, so end it.
 */
async function recoverOpenEdit() {
  const open = await prefs?.get('openEdit').catch(() => undefined);
  if (!open) return;
  await prefs.set('openEdit', null).catch(() => undefined);
  if (open.sessionUid !== session.id) return;
  const ended = await session.abortTransaction().catch(() => false);
  if (ended) say(`The window closed during "${open.name}", so LUNA's unfinished edit was ended and undone.`);
}

async function connect() {
  for (;;) {
    try {
      luna = await Luna.connect();
      break;
    } catch (e) {
      say(e instanceof Luna.NotRunning ? 'waiting for LUNA…' : e.message);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  Luna.bindShortcuts(luna);
  prefs = luna.preferences.context('com.connor.lyric-stutter');
  AddOnLogic.journal = {
    begin: (s, name) => prefs.set('openEdit', { sessionUid: s.id, name, at: Date.now() }),
    end: () => prefs.set('openEdit', null),
  };
  void help.firstRun(prefs).catch(() => undefined);
  await luna.sessions.ready();
  luna.sessions.focused.onChange(() => run(bindSession()));
  luna.sessions.items.onChange(() => run(bindSession()));
  luna.status.onChange(() => { if (luna.status.value === 'disconnected') say('reconnecting…'); });
  await bindSession();
}

// ---- Tutorial ----

const TOUR_STEPS = [
  {
    title: 'Welcome to Lyric Stutter',
    body: '<p>Lyric Stutter repeats the start of a sung word on a new track, so the vocal stutters into it.</p><p>This quick tour shows each part of the window. It takes about a minute.</p>',
  },
  {
    title: 'Select a vocal',
    target: ['#transcribeBar', '#words'],
    body: '<p>Select a vocal clip in LUNA. Its transcribed words appear here.</p><p>No words yet? Click <b>Transcribe Lyrics</b> and LUNA works out where each word is sung.</p>',
  },
  {
    title: 'Pick a word',
    target: '#words',
    body: '<p>Click the word you want to stutter into. LUNA\'s playhead jumps to it so you can hear it.</p><p>Use <b>Find a word</b> above to search long lyrics. Greyed words have no timing yet.</p>',
  },
  {
    title: 'Follow selection and All lyrics',
    target: '#viewBtns',
    body: '<p><b>Follow selection</b> picks the word under LUNA\'s timeline selection, so you can choose by selecting in the edit window.</p><p><b>All lyrics</b> lists every transcribed word in the session, not only the selected clip\'s.</p>',
  },
  {
    title: 'Shape the stutter',
    target: '#panel .grid',
    body: '<p><b>Repeats</b> and <b>Grid</b> set an even stutter, and <b>Feel</b> puts it on LUNA\'s grid straight, dotted, as triplets or swung. Turn on <b>Accelerate</b> to make the repeats speed up into the word.</p><p><b>Slice</b> is how much of each repeat plays, <b>Build-up</b> is the gain of the first repeat (the rest rise to 0 dB), and <b>Fades</b> smooth the slice edges.</p>',
  },
  {
    title: 'Check the preview',
    target: '#preview',
    body: '<p>The preview draws each repeat leading into the word, so you can see the rhythm before you make it.</p><p>Cmd+click a slider to reset it, or click its number to type a value.</p>',
  },
  {
    title: 'Create it',
    target: '#panel .actions',
    body: '<p><b>Create stutter track</b> puts the slices on a new track under the vocal. Your original audio isn\'t touched. On a warped vocal, each slice keeps its stretch.</p>',
  },
  {
    title: 'Try Another',
    target: ['#again', '#panel .actions'],
    body: '<p>Not quite it? <b>Try Another</b> undoes the last stutter and makes a new take: a few more or fewer repeats, a different slice length and build-up. Your grid and feel stay.</p><p>It works until you edit something else in LUNA, so it never undoes your own work.</p>',
  },
  {
    title: 'Undo All',
    target: ['#undoAll', '#panel .actions'],
    body: '<p>Changed your mind? <b>Undo All</b> removes the last stutter in one click: its track, clips, gains and fades.</p><p>If you edited something else since, only the stutter track goes, and your edits stay.</p>',
  },
  {
    title: 'That\'s it',
    target: '#help',
    body: '<p>Click <b>?</b> any time to see this tour again.</p>',
  },
];

const help = AddOnTour.setup({ name: 'com.connor.lyric-stutter', steps: TOUR_STEPS, icon: 'icon.png', button: $('help') });

wireControls();
renderPanel();
connect();
