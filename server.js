import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import pty from 'node-pty';
import { WebSocketServer } from 'ws';
import { savedSessions, liveSessions, alive, UUID } from './sessions.js';

const run = promisify(execFile);
const WIN = process.platform === 'win32';
const PORT = Number(process.env.PORT) || 4317;
const ROOT = import.meta.dirname;
const URL_ = `http://127.0.0.1:${PORT}`;
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const SCROLLBACK = 500_000;

const files = {
  '/': ['public/index.html', 'text/html'],
  '/app.js': ['public/app.js', 'text/javascript'],
  '/style.css': ['public/style.css', 'text/css'],
  '/xterm.css': ['node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
  '/xterm.js': ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript'],
  '/fit.js': ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript'],
  '/links.js': ['node_modules/@xterm/addon-web-links/lib/addon-web-links.js', 'text/javascript'],
};

const terminals = new Map();

function findClaude() {
  try {
    const hits = execFileSync(WIN ? 'where.exe' : 'which', ['claude'], { encoding: 'utf8' }).split(/\r?\n/);
    const exe = WIN ? hits.find((h) => h.endsWith('.exe')) : hits[0];
    if (exe) return [exe, []];
    if (hits.some((h) => h.endsWith('.cmd'))) return ['cmd.exe', ['/c', 'claude']];
  } catch { /* reported below */ }
  return null;
}
const claude = findClaude();

// If the deck itself was started from inside Claude Code, these would make
// every session in it think it is a nested child. Tool shells also set NO_COLOR,
// which would turn off themes in every terminal here.
const NESTED = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|CHILD_\w+|SESSION_\w+|MESSAGING_\w+|STARTER_\w+|SSE_PORT))$/;
function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (NESTED.test(key) || /^(NO_COLOR|FORCE_COLOR)$/i.test(key)) delete env[key];
  }
  return { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
}

class UserError extends Error {}

function openTerminal({ kind, cwd, sessionId, fork, title }) {
  const dir = path.resolve(cwd || os.homedir());
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(`Folder not found: ${dir}`);
  let file, args;
  if (kind === 'shell') {
    [file, args] = WIN ? ['powershell.exe', ['-NoLogo']] : [process.env.SHELL || 'bash', []];
  } else {
    if (!claude) throw new UserError('Claude Code was not found on your PATH.');
    if (sessionId && !UUID.test(sessionId)) throw new UserError('That is not a valid session id.');
    file = claude[0];
    args = [...claude[1], ...(sessionId ? ['--resume', sessionId, ...(fork ? ['--fork-session'] : [])] : [])];
  }
  const proc = pty.spawn(file, args, { name: 'xterm-256color', cols: 100, rows: 30, cwd: dir, env: cleanEnv() });
  const term = {
    id: randomUUID(), kind: kind === 'shell' ? 'shell' : 'claude', cwd: dir, proc, pid: proc.pid,
    title: title || '', sessionId: fork ? null : sessionId || null, buffer: '', clients: new Set(), exited: false,
  };
  const send = (msg) => { for (const ws of term.clients) ws.send(JSON.stringify(msg)); };
  proc.onData((d) => {
    term.buffer = (term.buffer + d).slice(-SCROLLBACK);
    send({ t: 'o', d });
  });
  proc.onExit(({ exitCode }) => { term.exited = true; send({ t: 'x', code: exitCode }); });
  terminals.set(term.id, term);
  return { id: term.id };
}

function closeTerminal(id) {
  const term = terminals.get(id);
  if (!term) return;
  try { if (!term.exited) term.proc.kill(); } catch { /* already gone */ }
  for (const ws of term.clients) ws.close();
  terminals.delete(id);
}

async function state() {
  const [saved, live] = await Promise.all([savedSessions(), liveSessions()]);
  const byPid = new Map(live.map((s) => [s.pid, s]));
  const ours = new Map();
  const open = [...terminals.values()].map((t) => {
    const s = t.exited ? null : byPid.get(t.pid);
    if (s) t.sessionId = s.id;
    if (t.sessionId && !t.exited) ours.set(t.sessionId, t.id);
    const title = s?.name || saved.find((x) => x.id === t.sessionId)?.title || t.title;
    return {
      id: t.id, kind: t.kind, cwd: t.cwd, sessionId: t.sessionId,
      title: title || (t.kind === 'shell' ? 'PowerShell' : 'New session'),
      status: t.exited ? 'ended' : s?.status || (t.kind === 'shell' ? 'shell' : 'starting'),
    };
  });
  const liveById = new Map(live.map((s) => [s.id, s]));
  const sessions = saved.map((s) => {
    const l = liveById.get(s.id);
    return { ...s, title: l?.name || s.title, terminal: ours.get(s.id) || null, elsewhere: l && !ours.has(s.id) ? l.status : null };
  });
  for (const l of live) {
    if (!ours.has(l.id) && !saved.some((s) => s.id === l.id)) {
      sessions.unshift({ id: l.id, title: l.name || 'New session', cwd: l.cwd, updatedAt: Date.now(), terminal: null, elsewhere: l.status });
    }
  }
  return { home: os.homedir(), terminals: open, sessions };
}

// Ends the copy running in another window, then resumes the same session here.
async function moveHere({ sessionId, cwd, title }) {
  const s = (await liveSessions()).find((x) => x.id === sessionId);
  if (s) {
    if (s.status === 'busy') throw new UserError('That session is still working. Move it when it is idle.');
    if (WIN) {
      const { stdout } = await run('tasklist', ['/FI', `PID eq ${s.pid}`, '/FO', 'CSV', '/NH']);
      if (!/^"(claude|node)\.exe"/i.test(stdout.trim())) throw new UserError('Could not confirm which window runs that session. Close it yourself, then resume it here.');
    }
    process.kill(s.pid);
    for (let i = 0; alive(s.pid); i++) {
      if (i > 50) throw new UserError('The other window did not close. Close it yourself, then resume it here.');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return openTerminal({ kind: 'claude', cwd, sessionId, title });
}

const actions = {
  '/api/open': openTerminal,
  '/api/move': moveHere,
  '/api/close': ({ id }) => { closeTerminal(id); return {}; },
  '/api/quit': () => { quit(); return {}; },
};

// These terminals can run anything, so only this page may talk to the server:
// Host blocks DNS rebinding, Origin blocks other websites.
const trusted = (req) => HOSTS.has(req.headers.host)
  && (!req.headers.origin || HOSTS.has(req.headers.origin.replace('http://', '')));

const server = http.createServer(async (req, res) => {
  const json = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
  if (!trusted(req)) return json(403, { error: 'Forbidden' });
  try {
    if (req.method === 'GET') {
      if (req.url === '/api/state') return json(200, await state());
      const file = files[req.url];
      if (!file) return json(404, { error: 'Not found' });
      return res.writeHead(200, { 'content-type': `${file[1]}; charset=utf-8` }).end(fs.readFileSync(path.join(ROOT, file[0])));
    }
    // Raw audio. Its content type also needs a preflight, so other websites cannot send it.
    if (req.method === 'POST' && req.url === '/api/voice' && req.headers['content-type'] === 'application/octet-stream') return json(200, await hear(req));
    const action = req.method === 'POST' && Object.hasOwn(actions, req.url) && actions[req.url];
    if (!action) return json(404, { error: 'Not found' });
    // A JSON content type cannot be sent cross-site without a preflight.
    if (req.headers['content-type'] !== 'application/json') return json(415, { error: 'JSON only' });
    let body = '';
    for await (const chunk of req) if ((body += chunk).length > 20_000) return json(413, { error: 'Too large' });
    json(200, await action(JSON.parse(body)));
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    json(e instanceof UserError ? 400 : 500, { error: e instanceof UserError ? e.message : 'Something went wrong. Details are in deck.log.' });
  }
});

// Speech to text, done on this PC by voice/transcribe.py. Started on first use.
const VOICE = path.join(ROOT, 'voice');
let voice = null;
function transcriber() {
  if (voice) return voice;
  const python = path.join(VOICE, '.venv', WIN ? 'Scripts/python.exe' : 'bin/python');
  if (!fs.existsSync(python)) throw new UserError('Voice input is not set up. See "Voice input" in README.md.');
  const proc = spawn(python, ['-I', path.join(VOICE, 'transcribe.py')], { cwd: VOICE, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = [];
  let out = '';
  proc.stderr.on('data', (d) => console.error(`voice: ${d}`.trim()));
  proc.stdout.on('data', (d) => {
    out += d;
    for (let i; (i = out.indexOf('\n')) >= 0; out = out.slice(i + 1)) {
      const msg = JSON.parse(out.slice(0, i));
      if (!msg.ready) waiting.shift()?.(msg);
    }
  });
  proc.on('exit', () => { voice = null; for (const done of waiting.splice(0)) done({ error: 'Voice input stopped. Try again.' }); });
  proc.stdin.on('error', () => {});
  voice = { proc, ask: (pcm) => new Promise((done) => { waiting.push(done); proc.stdin.write(`${pcm.toString('base64')}\n`); }) };
  return voice;
}

async function hear(req) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 4_000_000) throw new UserError('That was too long. Speak for under two minutes at a time.');
    parts.push(chunk);
  }
  const answer = await transcriber().ask(Buffer.concat(parts));
  if (answer.error) throw new UserError(answer.error);
  return { text: answer.text };
}

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const term = terminals.get(new URL(req.url, URL_).searchParams.get('id'));
  if (!trusted(req) || !req.headers.origin || !term) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.send(JSON.stringify({ t: 'replay', d: term.buffer, ended: term.exited }));
    term.clients.add(ws);
    ws.on('error', () => {});
    ws.on('close', () => term.clients.delete(ws));
    ws.on('message', (raw) => {
      if (term.exited) return;
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      try {
        if (m.t === 'i' && typeof m.d === 'string') term.proc.write(m.d);
        if (m.t === 'r' && m.cols > 1 && m.rows > 1 && m.cols < 1000 && m.rows < 1000) term.proc.resize(m.cols | 0, m.rows | 0);
      } catch { /* the process ended a moment before its exit event */ }
    });
  });
});

function quit() {
  for (const id of [...terminals.keys()]) closeTerminal(id);
  voice?.proc.kill();
  setTimeout(() => process.exit(0), 500);
}

// One terminal failing must not end all the others.
process.on('uncaughtException', (e) => console.error(new Date().toISOString(), e));
process.on('SIGINT', quit);

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use.` : e);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => console.log(`Claude Deck is running at ${URL_}`));
