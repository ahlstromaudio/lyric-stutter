// First-run tutorial: a short step-by-step tour that points at each part of the window.
// Shown once, the first time the Add On opens on this computer, and again from the ? button.
// Shared by Lyric Stutter and Reverse Swell; each page passes its own steps.
//
// "Seen" is kept in LUNA's preferences (luna.preferences.context(<add-on id>), key
// tutorialSeen): per computer, across sessions and launches. localStorage is a fallback for
// when LUNA can't be reached. The stored value is the tour's version, so a reworked tour
// (bump VERSION) shows once more.
(function () {
  const VERSION = 1;
  const KEY = 'tutorialSeen';

  /**
   * Where "seen" is kept: LUNA preferences when they answer, else localStorage.
   * `prefs` is a luna.preferences.context (or anything with async get/set), may be undefined.
   */
  function seenStore(prefs, name, local = globalThis.localStorage) {
    const localKey = `${name}.${KEY}`;
    const readLocal = () => { try { return Number(local?.getItem(localKey)) || 0; } catch { return 0; } };
    const writeLocal = (v) => { try { local?.setItem(localKey, String(v)); } catch { /* private mode */ } };
    return {
      async get() {
        if (prefs) {
          try {
            const v = await prefs.get(KEY);
            if (v != null) return Number(v) || 0;
          } catch { /* fall through to localStorage */ }
        }
        return readLocal();
      },
      async set(v) {
        writeLocal(v);
        if (prefs) await prefs.set(KEY, v).catch(() => undefined);
      },
    };
  }

  const hasSeen = async (store) => (await store.get()) >= VERSION;
  const markSeen = (store) => store.set(VERSION);

  // ---- The tour overlay ----

  const CSS = `
  .tour-shade { position: fixed; inset: 0; z-index: 1000; }
  .tour-hole { position: fixed; border-radius: 4px; pointer-events: none; transition: all .18s ease;
               box-shadow: 0 0 0 9999px rgba(10, 11, 12, .72); outline: 1px solid var(--luna-list-color-current, #FFBB00); }
  .tour-hole.none { left: 50% !important; top: 40% !important; width: 0 !important; height: 0 !important; outline: none; }
  .tour-card { position: fixed; z-index: 1001; left: 8px; right: 8px; max-width: 420px; margin: 0 auto;
               background: var(--luna-list-color-column-header, #2B2D2F); border: 1px solid var(--luna-list-color-border, #111314);
               border-radius: var(--luna-list-size-radius, 3px); box-shadow: 0 6px 24px rgba(0, 0, 0, .55);
               color: var(--luna-list-color-text-row, #F0F5F8); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;
               font: 12px/1.45 var(--luna-list-font-family, -apple-system, system-ui, sans-serif); }
  .tour-card:focus { outline: none; }
  .tour-top { display: flex; align-items: center; gap: 10px; }
  .tour-top img { width: 40px; height: 40px; border-radius: 8px; flex: none; }
  .tour-card h2 { margin: 0; flex: 1; font-size: 11px; font-weight: 600; letter-spacing: .05em; text-transform: uppercase;
                  color: var(--luna-list-color-text-title, #E5F5FF); }
  .tour-count { color: var(--luna-list-color-text-index, #AEB8C0); font-size: 11px; font-variant-numeric: tabular-nums; }
  .tour-body p { margin: 0 0 6px; color: var(--luna-list-color-text-detail, #BAC3CA); }
  .tour-body p:last-child { margin-bottom: 0; }
  .tour-body b { color: var(--luna-list-color-text-row, #F0F5F8); font-weight: 600; }
  .tour-dots { display: flex; gap: 4px; flex: 1; align-items: center; }
  .tour-dots span { width: 6px; height: 6px; border-radius: 50%; background: #4A5258; }
  .tour-dots span.on { background: var(--luna-list-color-current, #FFBB00); }
  .tour-nav { display: flex; gap: 6px; align-items: center; }
  .tour-nav button { font: inherit; color: inherit; background: #34373A; border: 1px solid var(--luna-list-color-border, #111314);
                     border-radius: 3px; padding: 4px 10px; cursor: pointer; }
  .tour-nav button:hover { background: #3D4145; }
  .tour-nav button:focus-visible { outline: 2px solid var(--luna-list-color-current, #FFBB00); outline-offset: 1px; }
  .tour-nav button.tour-skip { background: none; border-color: transparent; color: var(--luna-list-color-text-index, #AEB8C0); }
  .tour-nav button.tour-skip:hover { color: var(--luna-list-color-text-row, #F0F5F8); }
  .tour-nav button.tour-next { background: var(--luna-list-color-current, #FFBB00); border-color: var(--luna-list-color-current, #FFBB00);
                               color: #1A1B1D; font-weight: 600; }
  .tour-nav button.tour-next:hover { filter: brightness(1.08); }
  /* The ? button in the title band: the UI Kit's square title-band icon button. */
  .tour-help { flex: none; width: var(--luna-list-title-button-height, 24px); height: var(--luna-list-title-button-height, 24px); padding: 0;
               display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
               font: 600 12px/1 var(--luna-list-font-family, -apple-system, system-ui, sans-serif);
               background: var(--luna-list-title-button-fill, #202224); color: var(--luna-list-title-button-text, #CBD3D8);
               border: 1px solid var(--luna-list-title-button-border, #111314); border-radius: var(--luna-list-title-button-radius, 3px); }
  .tour-help:hover { background: var(--luna-list-title-button-fill-hover, #2B2D2F); color: var(--luna-list-title-button-text-hover, #F0F5F8); }
  .tour-help:focus-visible { outline: 2px solid var(--luna-list-color-current, #FFBB00); outline-offset: 1px; }
  `;

  function addStyle(doc) {
    if (doc.getElementById('tour-style')) return;
    const style = doc.createElement('style');
    style.id = 'tour-style';
    style.textContent = CSS;
    doc.head.append(style);
  }

  /** The first of a step's targets that is on screen (not hidden), or null. */
  function findTarget(doc, target) {
    if (!target) return null;
    for (const sel of [].concat(target)) {
      for (const el of doc.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return el;
      }
    }
    return null;
  }

  /**
   * A tour over `steps`: [{ title, body (HTML, written by us), target? (selector or list) }].
   * `onClose` runs when the tour ends, finished or skipped.
   */
  function create({ steps, icon, onClose, doc = document }) {
    let at = 0;
    let shade, hole, card, lastFocus;

    const place = () => {
      if (!card) return;
      const el = findTarget(doc, steps[at].target);
      const vh = doc.documentElement.clientHeight;
      if (!el) {
        hole.classList.add('none');
        card.style.top = `${Math.max(8, (vh - card.offsetHeight) / 2)}px`;
        return;
      }
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      const pad = 4;
      hole.classList.remove('none');
      Object.assign(hole.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
      const h = card.offsetHeight;
      const below = r.bottom + pad + 8;
      const above = r.top - pad - 8 - h;
      // Below the target if it fits, else above, else over the bottom of the window.
      const top = below + h <= vh - 8 ? below : above >= 8 ? above : Math.max(8, vh - h - 8);
      card.style.top = `${top}px`;
    };

    const show = () => {
      const s = steps[at];
      const last = at === steps.length - 1;
      card.replaceChildren();
      const top = doc.createElement('div');
      top.className = 'tour-top';
      if (at === 0 && icon) {
        const img = doc.createElement('img');
        img.src = icon;
        img.alt = '';
        top.append(img);
      }
      const h = doc.createElement('h2');
      h.id = 'tour-title';
      h.textContent = s.title;
      const count = doc.createElement('span');
      count.className = 'tour-count';
      count.textContent = `${at + 1} / ${steps.length}`;
      top.append(h, count);
      const body = doc.createElement('div');
      body.className = 'tour-body';
      body.id = 'tour-body';
      body.innerHTML = s.body; // fixed text from this Add On, never user data
      const nav = doc.createElement('div');
      nav.className = 'tour-nav';
      const dots = doc.createElement('div');
      dots.className = 'tour-dots';
      dots.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < steps.length; i++) {
        const d = doc.createElement('span');
        if (i === at) d.className = 'on';
        dots.append(d);
      }
      const btn = (label, cls, fn) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = cls;
        b.textContent = label;
        b.onclick = fn;
        return b;
      };
      nav.append(dots);
      if (!last) nav.append(btn('Skip', 'tour-skip', close));
      if (at > 0) nav.append(btn('Back', 'tour-back', () => go(at - 1)));
      const next = btn(last ? 'Done' : at === 0 ? 'Show me' : 'Next', 'tour-next', () => (last ? close() : go(at + 1)));
      nav.append(next);
      card.append(top, body, nav);
      place();
      next.focus();
    };

    const go = (i) => {
      at = Math.max(0, Math.min(steps.length - 1, i));
      show();
    };

    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); if (at < steps.length - 1) go(at + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); if (at > 0) go(at - 1); }
      else if (e.key === 'Tab') {
        // Keep focus in the card while the tour is open.
        const items = [...card.querySelectorAll('button')];
        const i = items.indexOf(doc.activeElement);
        e.preventDefault();
        items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
      }
    };

    function open(from = 0) {
      if (card) return go(from);
      addStyle(doc);
      lastFocus = doc.activeElement;
      at = from;
      shade = doc.createElement('div');
      shade.className = 'tour-shade';
      hole = doc.createElement('div');
      hole.className = 'tour-hole none';
      card = doc.createElement('div');
      card.className = 'tour-card';
      card.tabIndex = -1;
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
      card.setAttribute('aria-labelledby', 'tour-title');
      card.setAttribute('aria-describedby', 'tour-body');
      shade.append(hole);
      doc.body.append(shade, card);
      doc.addEventListener('keydown', onKey, true);
      doc.defaultView?.addEventListener('resize', place);
      show();
    }

    function close() {
      if (!card) return;
      doc.removeEventListener('keydown', onKey, true);
      doc.defaultView?.removeEventListener('resize', place);
      shade.remove();
      card.remove();
      shade = hole = card = undefined;
      lastFocus?.focus?.();
      onClose?.();
    }

    return { open, close, get isOpen() { return !!card; }, get step() { return at; } };
  }

  /**
   * Wire it up: the ? button opens the tour; after connecting, call `firstRun(prefs)` to show
   * it once if this computer hasn't seen it.
   */
  function setup({ name, steps, icon, button, doc = document }) {
    let store = seenStore(undefined, name);
    const tour = create({ steps, icon, doc, onClose: () => void markSeen(store) });
    addStyle(doc);
    if (button) button.onclick = () => tour.open(0);
    return {
      tour,
      async firstRun(prefs) {
        store = seenStore(prefs, name);
        if (!(await hasSeen(store)) && !tour.isOpen) tour.open(0);
      },
    };
  }

  globalThis.AddOnTour = { VERSION, KEY, seenStore, hasSeen, markSeen, create, setup };
})();
