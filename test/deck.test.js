import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';
import { describe } from '../sessions.js';

const PORT = 4399;
const base = `http://127.0.0.1:${PORT}`;

test('a chosen name beats the automatic title, and the starting folder is kept', () => {
  const recs = [
    { type: 'user', cwd: 'C:\\Users\\me\\sub', message: { content: 'hello' } },
    { type: 'user', cwd: 'C:\\Users\\me', message: { content: 'again' } },
    { type: 'custom-title', customTitle: 'Mine' }, { type: 'ai-title', aiTitle: 'Auto' },
  ];
  assert.deepEqual(describe(recs, 'C--Users-me'), { title: 'Mine', cwd: 'C:\\Users\\me' });
  assert.equal(describe(recs.slice(0, 2), 'x').title, 'hello');
});

const get = (headers) => new Promise((done) => http.get(`${base}/api/state`, { headers }, (r) => { r.resume(); done(r.statusCode); }));
const post = (url, body, headers = {}) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('server', async (t) => {
  const child = spawn(process.execPath, ['server.js'], { cwd: new URL('..', import.meta.url), env: { ...process.env, PORT, NO_COLOR: '1' } });
  t.after(() => child.kill());
  await once(child.stdout, 'data');

  await t.test('rejects other hosts and other websites', async () => {
    assert.equal(await get({}), 200);
    assert.equal(await get({ host: 'evil.example' }), 403);
    assert.equal(await get({ origin: 'https://evil.example' }), 403);
    assert.equal((await post('/api/open', {}, { 'content-type': 'text/plain' })).status, 415);
  });

  await t.test('rejects bad folders and session ids', async () => {
    assert.equal((await post('/api/open', { cwd: '/no/such/folder' })).status, 400);
    assert.equal((await post('/api/open', { cwd: os.homedir(), sessionId: '--evil' })).status, 400);
  });

  await t.test('survives a terminal that exits by itself while being resized', async () => {
    const { id } = await (await post('/api/open', { kind: 'shell', cwd: os.homedir() })).json();
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?id=${id}`, { origin: base });
    let ended = false;
    ws.on('message', (m) => { if (JSON.parse(m).t === 'x') ended = true; });
    await once(ws, 'open');
    ws.send(JSON.stringify({ t: 'i', d: 'exit\r' }));
    for (let i = 0; i < 1000 && !ended; i++) {
      ws.send(JSON.stringify({ t: 'r', cols: 80 + (i % 9), rows: 30 }));
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(ended);
    await post('/api/close', { id });
    assert.equal(await get({}), 200);
  });

  await t.test('runs a shell, replays it on reconnect, and closes it', async () => {
    const { id } = await (await post('/api/open', { kind: 'shell', cwd: os.homedir() })).json();
    const blocked = new WebSocket(`ws://127.0.0.1:${PORT}/ws?id=${id}`, { origin: 'https://evil.example' });
    await once(blocked, 'error');
    const until = (ws, text) => new Promise((done) => { let all = ''; ws.on('message', (m) => { all += JSON.parse(m).d ?? ''; if (all.includes(text)) done(); }); });
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?id=${id}`, { origin: base });
    const seen = until(ws, 'deck-42-end');
    await once(ws, 'open');
    ws.send(JSON.stringify({ t: 'i', d: 'echo "deck-$(40+2)$env:NO_COLOR-end"\r' }));
    await seen;
    ws.close();
    const again = new WebSocket(`ws://127.0.0.1:${PORT}/ws?id=${id}`, { origin: base });
    await until(again, 'deck-42-end');
    await post('/api/close', { id });
    const { terminals } = await (await fetch(`${base}/api/state`)).json();
    assert.equal(terminals.length, 0);
  });
});
