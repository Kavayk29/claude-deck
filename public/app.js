const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const tiles = new Map();
const grid = $('#grid');
let data = { terminals: [], sessions: [], home: '' };

const LABELS = { busy: 'Working', idle: 'Ready', waiting: 'Needs you', ended: 'Ended', starting: 'Starting', shell: '' };
const folder = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;

async function api(url, body) {
  const res = await fetch(url, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error);
  return out;
}

let toastTimer;
function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 6000);
}

function ask(title, text, choices) {
  const d = $('#dialog');
  d.querySelector('h2').textContent = title;
  d.querySelector('p').textContent = text;
  d.querySelector('.row').replaceChildren(
    el('button', { value: '', textContent: 'Cancel' }),
    ...choices.map(([value, label], i) => el('button', { value, textContent: label, className: i === choices.length - 1 ? 'primary' : '' })));
  d.returnValue = '';
  d.showModal();
  return new Promise((done) => d.addEventListener('close', () => done(d.returnValue), { once: true }));
}

async function start(url, body) {
  try {
    const { id } = await api(url, body);
    await refresh();
    show(id);
  } catch (e) { toast(e.message); }
}

async function pick(s) {
  if (s.terminal) return show(s.terminal);
  const base = { kind: 'claude', cwd: s.cwd, sessionId: s.id, title: s.title };
  if (!s.elsewhere) return start('/api/open', base);
  const busy = s.elsewhere === 'busy';
  const choice = await ask('This session is open in another window',
    busy ? 'It is working right now, so it cannot be moved yet. You can open a separate copy of the conversation here.'
      : 'Moving it ends Claude in the other window and continues the same conversation here. Anything typed there but not sent is lost.',
    busy ? [['copy', 'Open a copy']] : [['copy', 'Open a copy'], ['move', 'Move it here']]);
  if (choice === 'copy') start('/api/open', { ...base, fork: true });
  if (choice === 'move') start('/api/move', base);
}

function show(id) {
  const tile = tiles.get(id);
  if (!tile) return;
  if (grid.classList.contains('solo') && !tile.root.classList.contains('max')) maximize(tile);
  tile.root.scrollIntoView({ block: 'nearest' });
  tile.term.focus();
}

function maximize(tile) {
  const on = !tile.root.classList.contains('max');
  for (const t of tiles.values()) t.root.classList.remove('max');
  tile.root.classList.toggle('max', on);
  grid.classList.toggle('solo', on);
  layout();
  tile.term.focus();
}

function connect(tile) {
  const ws = new WebSocket(`ws://${location.host}/ws?id=${tile.id}`);
  tile.ws = ws;
  ws.onmessage = ({ data: raw }) => {
    const m = JSON.parse(raw);
    if (m.t === 'o') showOutput(tile, m.d);
    if (m.t === 'x') showOutput(tile, `\r\n\x1b[33mThis terminal has ended (code ${m.code}).\x1b[0m\r\n`);
    if (m.t === 'replay') {
      // Replayed output can contain terminal queries; answering them again would type into Claude.
      tile.replaying = true;
      dropPreview(tile.preview);
      tile.preview = null;
      tile.term.reset();
      tile.term.write(m.d, () => { tile.replaying = false; tile.size = ''; fit(tile); });
    }
  };
  ws.onclose = () => { if (tiles.has(tile.id)) setTimeout(() => tiles.has(tile.id) && connect(tile), 1500); };
}

function send(tile, msg) {
  if (tile.ws?.readyState === WebSocket.OPEN) tile.ws.send(JSON.stringify(msg));
}

function fit(tile) {
  if (!tile.screen.clientWidth || tile.replaying) return;
  const size = tile.fit.proposeDimensions();
  if (!size || tile.size === `${size.cols}x${size.rows}`) return;
  const first = !tile.size;
  tile.size = `${size.cols}x${size.rows}`;
  if (first) tile.term.resize(size.cols, size.rows);
  else previewSize(tile, size);
  send(tile, { t: 'r', cols: size.cols, rows: size.rows });
}

// Windows redraws the whole screen on every resize, and each redraw can leave a
// half-drawn copy in the scroll history. So while a size is changing, a temporary
// terminal on top shows the redraws, and the real one is resized once at the end.
function previewSize(tile, { cols, rows }) {
  if (!tile.preview) {
    const node = el('div', { className: 'preview' });
    const term = new Terminal({ ...TERM_OPTIONS, scrollback: 0, disableStdin: true, cursorBlink: false });
    tile.screen.append(node);
    term.open(node);
    tile.preview = { node, term };
  }
  const { preview } = tile;
  preview.term.resize(cols, rows);
  preview.output = ''; // only what is drawn for the newest size gets kept
  clearTimeout(preview.timer);
  const timer = preview.timer = setTimeout(() => preview.term.write('', () => {
    if (tile.preview !== preview || preview.timer !== timer) return; // resized again meanwhile
    tile.preview = null;
    tile.term.resize(cols, rows);
    const keep = linesScrolledOff(tile.term, preview.term);
    tile.term.write((keep ? `\x1b[${rows};1H${'\n'.repeat(keep)}` : '') + preview.output, () => dropPreview(preview));
  }), 300);
}

// Windows may have scrolled lines away during the resize without saying so. Finds how
// many, so they can go into the history here instead of being drawn over.
function linesScrolledOff(real, redrawn) {
  const screen = (t) => Array.from({ length: t.rows }, (_, i) => t.buffer.active.getLine(t.buffer.active.baseY + i)?.translateToString(true) ?? '');
  const before = screen(real), top = screen(redrawn).slice(0, 4);
  if (!top.some((line) => line.trim())) return 0;
  return Math.max(0, before.findIndex((_, k) => top.every((line, i) => before[k + i] === line)));
}

function dropPreview(preview) {
  if (!preview) return;
  clearTimeout(preview.timer);
  preview.term.dispose();
  preview.node.remove();
}

function showOutput(tile, d) {
  const { preview } = tile;
  if (!preview) return tile.term.write(d);
  preview.output += d;
  // Stays hidden until it has something to show, so the session never flashes empty.
  preview.term.write(d, () => preview.node.classList.add('on'));
}

// Refits while a resize is still going on, not only once it stops, but no faster
// than a session can redraw.
const FIT_EVERY = 60;
function fitSoon(tile) {
  if (tile.timer) return;
  tile.timer = setTimeout(() => {
    tile.timer = 0;
    tile.fitAt = performance.now();
    if (tiles.has(tile.id)) fit(tile);
  }, Math.max(0, FIT_EVERY - (performance.now() - (tile.fitAt || 0))));
}

const TERM_OPTIONS = {
  fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize: 13, scrollback: 8000, cursorBlink: true,
  theme: { background: '#0c1013', foreground: '#e4eaed', cursor: '#62c3b0', selectionBackground: '#3b5560' },
};

function addTile(t) {
  const title = el('b'), where = el('span', { className: 'where' }), status = el('span', { className: 'status' });
  const max = el('button', { textContent: '⤢', title: 'Maximize or restore (Alt+0)', ariaLabel: 'Maximize or restore' });
  const close = el('button', { textContent: '✕', title: 'Close', ariaLabel: 'Close terminal' });
  const mic = el('button', { className: 'mic', textContent: '🎤', title: 'Speak instead of typing (Alt+M). Say "send" to send.', ariaLabel: 'Speak instead of typing' });
  const screen = el('div', { className: 'screen' });
  const root = el('article', { className: 'tile' }, el('div', { className: 'bar' }, title, where, status, mic, max, close), screen);
  const term = new Terminal(TERM_OPTIONS);
  const tile = { id: t.id, root, title, where, status, screen, term, mic, fit: new FitAddon.FitAddon() };
  tiles.set(t.id, tile);
  grid.append(root);
  term.loadAddon(tile.fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon());
  term.open(screen);
  term.onData((d) => { if (!tile.replaying) send(tile, { t: 'i', d }); });
  term.attachCustomKeyEventHandler((e) => {
    if (e.altKey && !e.ctrlKey && /^Digit\d$/.test(e.code)) return false;
    if (e.altKey && !e.ctrlKey && e.code === 'KeyM') {
      if (e.type === 'keydown') { dictate(tile); e.preventDefault(); }
      return false;
    }
    if (e.ctrlKey && !e.altKey && e.code === 'KeyV') return false; // let the browser paste
    if (e.ctrlKey && !e.altKey && e.code === 'KeyC' && term.hasSelection()) {
      if (e.type === 'keydown') { navigator.clipboard.writeText(term.getSelection()); term.clearSelection(); e.preventDefault(); }
      return false;
    }
    if (e.shiftKey && e.key === 'Enter') {
      if (e.type === 'keydown') { send(tile, { t: 'i', d: '\x1b\r' }); e.preventDefault(); }
      return false;
    }
    return true;
  });
  root.addEventListener('focusin', () => {
    root.classList.remove('attention');
    status.textContent = LABELS[tile.state] ?? tile.state ?? '';
  });
  mic.onclick = () => dictate(tile);
  max.onclick = () => maximize(tile);
  close.onclick = () => closeTile(tile);
  new ResizeObserver(() => fitSoon(tile)).observe(screen);
  connect(tile);
}

// Voice input. Words are typed into the terminal as you speak and corrected as more is heard; nothing is sent
// until you say "send". "Stop" stops listening and keeps the text, "cancel" removes it, "scratch that" removes
// the last sentence. Speech becomes text on this PC (voice/transcribe.py).
const PAUSE = 700;          // ms of quiet that ends a sentence
const UPDATE = 600;         // ms between live guesses while you speak
const GIVE_UP = 30000;      // ms of silence before it stops listening by itself
let recording = null;

const COMMAND = /^\W*(?:(send|send it|send that|send message)|(stop|stop listening|that's all)|(cancel|cancel that|clear|clear all)|(scratch that|delete that|undo|undo that))\W*$/i;
const ENDING = /^(.*?)[\s,.!?]+(send it|send that|send)\W*$/i;

function transcribe(chunks) {
  const pcm = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) for (const v of c) pcm[at++] = Math.max(-1, Math.min(1, v)) * 32767;
  return fetch('/api/voice', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: pcm.buffer })
    .then((r) => r.json()).then(({ text, error }) => { if (error) throw new Error(error); return text || ''; });
}

async function dictate(tile) {
  if (recording) return recording.stop();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    return toast('The browser could not use the microphone. Click the icon at the right of the address bar to allow it.');
  }
  const audio = new AudioContext({ sampleRate: 16000 });
  audio.resume(); // a keyboard shortcut may not count as a click for the browser's sound rules
  const source = audio.createMediaStreamSource(stream);
  const node = audio.createScriptProcessor(2048, 1, 1);
  const me = recording = { tile };
  let noise = 0.004, phrase = [], talking = false, lastSound = performance.now();
  let shown = '';            // the live guess for the current sentence, as typed in the terminal
  const typed = [];          // finished sentences typed so far, for "scratch that" and "cancel"
  let work = Promise.resolve(), pending = 0, phraseNo = 0, guessing = false, ended = false;

  const erase = (text) => { if (text) send(tile, { t: 'i', d: '\x7f'.repeat([...text].length) }); };
  const show = (text) => {
    // only rewrite what changed, so the line does not flicker
    let same = 0;
    const a = [...shown], b = [...text];
    while (same < a.length && same < b.length && a[same] === b[same]) same++;
    erase(a.slice(same).join(''));
    if (b.length > same) send(tile, { t: 'i', d: b.slice(same).join('') });
    shown = text;
  };
  const say = (text) => { tile.mic.title = text; };

  const finishPhrase = (chunks) => {
    phraseNo++;  // late live guesses for this sentence are dropped
    pending++;
    work = work.then(async () => {
      let text = (await transcribe(chunks).catch((e) => { toast(e.message); return ''; })).trim();
      const command = text.match(COMMAND);
      const ending = !command && text.match(ENDING);
      if (ending) text = ending[1];
      if (command) {
        show('');
        if (command[1]) { me.stop(); send(tile, { t: 'i', d: '\r' }); }
        else if (command[2]) me.stop();
        else if (command[3]) { erase(typed.splice(0).join('')); me.stop(); }
        else if (command[4]) erase(typed.pop() || '');
        return;
      }
      const words = text ? `${text} ` : '';
      show(words);
      if (words) typed.push(words);
      shown = '';
      if (ending) { me.stop(); send(tile, { t: 'i', d: '\r' }); }
    }).finally(() => { pending--; });
  };

  const guess = (chunks) => {
    if (guessing || pending) return;  // wait until the sentence before is typed
    guessing = true;
    const no = phraseNo;
    transcribe(chunks).then((text) => {
      if (!ended && no === phraseNo && !pending && !COMMAND.test(text) && !ENDING.test(text)) show(text.trim());
    }, () => {}).finally(() => { guessing = false; });
  };

  me.stop = () => {
    if (recording !== me) return;
    recording = null;
    node.disconnect(); source.disconnect(); stream.getTracks().forEach((t) => t.stop()); audio.close();
    if (talking && phrase.length && !ended) { ended = true; finishPhrase(phrase); }
    ended = true;
    tile.mic.classList.remove('on');
    tile.mic.title = 'Speak instead of typing (Alt+M). Say "send" to send.';
    tile.term.focus();
  };

  let sinceGuess = 0;
  node.onaudioprocess = (e) => {
    if (recording !== me) return;
    const samples = new Float32Array(e.inputBuffer.getChannelData(0));
    const level = Math.sqrt(samples.reduce((s, v) => s + v * v, 0) / samples.length);
    const now = performance.now();
    const loud = level > Math.max(0.012, noise * 3);
    if (loud) { talking = true; lastSound = now; } else noise = noise * 0.95 + level * 0.05;
    if (talking) {
      phrase.push(samples);
      sinceGuess += samples.length / 16;
      if (now - lastSound > PAUSE) {               // end of a sentence: type the final version
        finishPhrase(phrase);
        phrase = []; talking = false; sinceGuess = 0;
      } else if (sinceGuess > UPDATE) {            // still talking: show a live guess
        sinceGuess = 0;
        guess([...phrase]);
      }
    } else {
      phrase = [samples];                          // keep a moment before the first sound
      if (now - lastSound > GIVE_UP) me.stop();
    }
  };
  source.connect(node);
  node.connect(audio.destination);
  tile.mic.classList.add('on');
  say('Listening. Say "send" to send, "stop" to stop, "cancel" to remove the text.');
  toast('Listening. Say "send" to send it, "stop" to stop, or "cancel" to remove the text.');
}

async function closeTile(tile) {
  if (tile.state === 'busy' || tile.state === 'waiting') {
    const ok = await ask('Close this session?', 'Claude is in the middle of something and will be stopped. The conversation stays in the list, so you can resume it later.', [['yes', 'Close it']]);
    if (!ok) return;
  }
  try { await api('/api/close', { id: tile.id }); } catch (e) { return toast(e.message); }
  refresh();
}

function removeTile(tile) {
  if (recording?.tile === tile) recording.stop();
  tiles.delete(tile.id);
  tile.ws.close();
  dropPreview(tile.preview);
  tile.term.dispose();
  tile.root.remove();
  if (tile.root.classList.contains('max')) grid.classList.remove('solo');
}

// Tiles sit in rows. Each row has its own column widths, and every size is a
// share of the space available, so a layout survives resizing the window.
const GAP = 8, MIN_W = 220, MIN_H = 120, ROW_H = 240;
const savedSizes = (() => { try { return JSON.parse(localStorage.sizes) || {}; } catch { return {}; } })();
let plan = { key: '', handles: [] };

function layout() {
  const solo = grid.classList.contains('solo');
  const list = solo ? [...tiles.values()].filter((t) => t.root.classList.contains('max')) : [...tiles.values()];
  const n = list.length;
  const chosen = matchMedia('(max-width: 800px)').matches ? 1 : Number($('#columns').value);
  const cols = Math.max(1, Math.min(n, chosen || (n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4)));
  const key = solo ? 'solo' : `${n}/${cols}`;
  if (key !== plan.key) {
    for (const h of plan.handles) h.node.remove();
    const counts = [];
    for (let left = n; left > 0; left -= cols) counts.push(Math.min(left, cols));
    const saved = solo ? null : savedSizes[key];
    plan = { key, handles: [], heights: saved?.heights || counts.map(() => 1 / counts.length), widths: saved?.widths || counts.map((c) => Array(c).fill(1 / c)) };
    plan.widths.forEach((row, r) => {
      const down = r < counts.length - 1;
      if (down) addHandle({ r });
      row.slice(1).forEach((_, c) => { addHandle({ r, c }); if (down) addHandle({ r, c, corner: true }); });
    });
  }
  const rows = plan.heights.length;
  plan.w = grid.clientWidth - GAP;
  plan.h = Math.max(grid.clientHeight, rows * ROW_H) - GAP;
  let i = 0, y = 0;
  const xs = [], ys = [];
  plan.widths.forEach((row, r) => {
    let x = 0;
    xs.push([]);
    row.forEach((share, c) => {
      place(list[i++].root, GAP + x, y, share * plan.w - GAP, plan.heights[r] * plan.h - GAP + (r === rows - 1 ? GAP : 0));
      x += share * plan.w;
      xs[r][c] = x;
    });
    y += plan.heights[r] * plan.h;
    ys.push(y);
  });
  for (const { node, r, c, corner } of plan.handles) {
    const top = r ? ys[r - 1] : 0;
    if (corner) place(node, xs[r][c] - 4, ys[r] - GAP - 4, GAP + 8, GAP + 8);
    else if (c === undefined) place(node, GAP, ys[r] - GAP, plan.w - GAP, GAP);
    else place(node, xs[r][c], top, GAP, ys[r] - top - GAP);
  }
}

function place(node, x, y, w, h) {
  Object.assign(node.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
}

// Moves the line between two neighbours; what one gains the other loses.
function shift(shares, i, delta, min) {
  const both = shares[i] + shares[i + 1];
  const floor = Math.min(min, both / 2);
  shares[i] = Math.min(both - floor, Math.max(floor, shares[i] + delta));
  shares[i + 1] = both - shares[i];
}

function addHandle({ r, c, corner }) {
  const wide = c !== undefined, tall = !wide || corner;
  const node = el('div', { className: `handle ${corner ? 'corner' : wide ? 'col' : 'row'}`, title: 'Drag to resize, double-click to even out' });
  const p = plan;
  const move = (dx, dy) => {
    if (wide && dx) shift(p.widths[r], c, dx / p.w, MIN_W / p.w);
    if (tall && dy) shift(p.heights, r, dy / p.h, MIN_H / p.h);
    layout();
  };
  const save = () => {
    savedSizes[p.key] = { heights: p.heights, widths: p.widths };
    localStorage.sizes = JSON.stringify(savedSizes);
  };
  node.onpointerdown = (e) => {
    if (e.button) return;
    e.preventDefault(); // keeps typing focus in the terminal
    node.setPointerCapture(e.pointerId);
    const from = { x: e.clientX, y: e.clientY, heights: [...p.heights], row: [...p.widths[r]] };
    node.classList.add('active');
    node.onpointermove = (m) => {
      // Always measured from the start, so the line stays under the pointer after hitting a limit.
      p.heights.splice(0, Infinity, ...from.heights);
      p.widths[r].splice(0, Infinity, ...from.row);
      move(m.clientX - from.x, m.clientY - from.y);
    };
    node.onlostpointercapture = () => { node.onpointermove = null; node.classList.remove('active'); save(); };
  };
  node.ondblclick = () => {
    if (wide) p.widths[r].fill(1 / p.widths[r].length);
    if (tall) p.heights.fill(1 / p.heights.length);
    layout();
    save();
  };
  if (!corner) {
    node.tabIndex = 0;
    node.role = 'separator';
    node.ariaOrientation = wide ? 'vertical' : 'horizontal';
    node.ariaLabel = wide ? 'Resize width' : 'Resize height';
    node.onkeydown = (e) => {
      const step = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key];
      if (!step) return;
      e.preventDefault();
      move(...step);
      save();
    };
  }
  plan.handles.push({ node, r, c, corner });
  grid.append(node);
}
new ResizeObserver(() => layout()).observe(grid);

function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}

const dot = (status) => { const d = el('span', { className: 'dot' }); d.dataset.s = status; return d; };
let drawn = '';
function drawSessions() {
  const q = $('#search').value.trim().toLowerCase();
  const list = data.sessions.filter((s) => `${s.title} ${s.cwd}`.toLowerCase().includes(q));
  const groups = [
    ['On this deck', list.filter((s) => s.terminal), (s) => LABELS[data.terminals.find((t) => t.id === s.terminal)?.status] || ''],
    ['Open in other windows', list.filter((s) => s.elsewhere && s.title !== 'Jarvis'), (s) => LABELS[s.elsewhere] || s.elsewhere],
    ['Recent', list.filter((s) => !s.terminal && !s.elsewhere && s.title !== 'Jarvis').slice(0, 100), (s) => ago(s.updatedAt)],
  ].filter(([, items]) => items.length);
  const rows = groups.map(([name, items, note]) => [name, items.map((s) => [s, `${folder(s.cwd)}, ${note(s)}`, s.elsewhere || data.terminals.find((t) => t.id === s.terminal)?.status])]);
  const key = JSON.stringify(rows.map(([n, items]) => [n, items.map(([s, note, status]) => [s.id, s.title, note, status])]));
  if (key === drawn) return; // keeps keyboard focus and scroll while nothing changed
  drawn = key;
  $('#sessions').replaceChildren(...rows.flatMap(([name, items]) => [
    el('h2', { textContent: name }),
    ...items.map(([s, note, status]) => el('button', { className: 'session', title: `${s.title}\n${s.cwd}`, onclick: () => pick(data.sessions.find((x) => x.id === s.id) || s) },
      el('b', { textContent: s.title }), el('small', {}, ...(status ? [dot(status)] : []), note))),
  ]));
  if (!rows.length) $('#sessions').append(el('h2', { textContent: q ? 'No sessions match' : 'No saved sessions yet' }));
}

let lost = false, stopped = false;
async function refresh() {
  if (stopped) return;
  try { data = await api('/api/state'); } catch {
    if (!lost) toast('Lost the connection to Claude Deck. Double-click Claude Deck.cmd to start it again.');
    lost = true;
    $('#summary').textContent = 'Disconnected';
    return;
  }
  lost = false;
  for (const tile of [...tiles.values()]) if (!data.terminals.some((t) => t.id === tile.id)) removeTile(tile);
  for (const t of data.terminals) {
    if (!tiles.has(t.id)) addTile(t);
    const tile = tiles.get(t.id);
    const needsYou = t.status === 'waiting' || (tile.state === 'busy' && t.status === 'idle');
    if (needsYou && t.status !== tile.state && !(document.hasFocus() && tile.root.contains(document.activeElement))) tile.root.classList.add('attention');
    if (t.status === 'busy') tile.root.classList.remove('attention');
    tile.state = t.status;
    tile.title.textContent = t.title;
    tile.where.textContent = folder(t.cwd);
    tile.where.title = t.cwd;
    tile.status.textContent = tile.root.classList.contains('attention') ? LABELS.waiting : LABELS[t.status] ?? t.status;
    tile.root.dataset.s = t.status;
  }
  layout();
  const working = data.terminals.filter((t) => t.status === 'busy').length;
  const need = [...tiles.values()].filter((t) => t.root.classList.contains('attention')).length;
  $('#summary').textContent = tiles.size ? `${tiles.size} open, ${working} working${need ? `, ${need} waiting for you` : ''}` : '';
  document.title = need ? `(${need}) Claude Deck` : 'Claude Deck';
  $('#empty').hidden = tiles.size > 0;
  if (!$('#cwd').value && document.activeElement !== $('#cwd')) $('#cwd').value = data.home;
  const folders = [...new Set([data.home, ...data.sessions.map((s) => s.cwd)])];
  if ($('#folders').children.length !== folders.length) $('#folders').replaceChildren(...folders.map((value) => el('option', { value })));
  drawSessions();
}

$('#new').onsubmit = (e) => {
  e.preventDefault();
  start('/api/open', { kind: e.submitter?.value || 'claude', cwd: $('#cwd').value.trim() });
};
$('#quit').onclick = async () => {
  const ok = await ask('Quit Claude Deck?', 'This stops every terminal in the deck. Your Claude conversations stay saved. Closing only the browser tab keeps everything running.', [['yes', 'Quit deck']]);
  if (!ok) return;
  stopped = true;
  try { await api('/api/quit', {}); } catch { /* it may stop before it answers */ }
  for (const tile of [...tiles.values()]) removeTile(tile);
  $('#summary').textContent = 'Stopped. Double-click Claude Deck.cmd to start it again, then reload this page.';
};
$('#search').oninput = drawSessions;
$('#toggle').onclick = () => document.body.classList.toggle('compact');
$('#columns').value = localStorage.columns || '0';
$('#columns').onchange = (e) => { localStorage.columns = e.target.value; layout(); };
addEventListener('keydown', (e) => {
  if (!e.altKey || e.ctrlKey || !/^Digit\d$/.test(e.code)) return;
  e.preventDefault();
  const n = Number(e.code.slice(5));
  const list = [...tiles.values()];
  if (n) { if (list[n - 1]) show(list[n - 1].id); return; }
  const current = list.find((t) => t.root.contains(document.activeElement));
  if (current) maximize(current);
});

await refresh();
setInterval(refresh, 2000);
