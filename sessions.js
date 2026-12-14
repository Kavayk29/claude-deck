// Reads what Claude Code already stores on disk. Never writes to it.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEAD = 128 * 1024;
const TAIL = 512 * 1024;
const cache = new Map();

function records(text) {
  const out = [];
  for (const line of text.split('\n')) {
    try { out.push(JSON.parse(line)); } catch { /* line cut by the read window */ }
  }
  return out;
}

function promptText(record) {
  if (record.type !== 'user' || record.isMeta) return '';
  const content = record.message?.content;
  const text = typeof content === 'string' ? content : content?.find?.((c) => c.type === 'text')?.text;
  return text && !text.startsWith('<') ? text : '';
}

// A session can change folder midway, but resuming only works from the folder
// it started in, which is the one its project directory is named after.
export function describe(recs, projectDir) {
  const cwds = [...new Set(recs.map((r) => r.cwd).filter(Boolean))];
  const last = (type, key) => recs.findLast((r) => r.type === type && r[key])?.[key];
  const title = last('custom-title', 'customTitle') || last('ai-title', 'aiTitle')
    || recs.map(promptText).find(Boolean) || last('last-prompt', 'lastPrompt') || 'Untitled session';
  return {
    title: title.replace(/\s+/g, ' ').trim().slice(0, 100),
    cwd: cwds.find((c) => c.replace(/[^a-zA-Z0-9]/g, '-') === projectDir) || cwds[0] || '',
  };
}

async function readEnds(file, size) {
  const handle = await fs.open(file);
  try {
    const read = async (start, length) => {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, start);
      return buffer.toString('utf8', 0, bytesRead);
    };
    if (size <= HEAD + TAIL) return await read(0, size);
    return `${await read(0, HEAD)}\n${await read(size - TAIL, TAIL)}`;
  } finally {
    await handle.close();
  }
}

export async function savedSessions() {
  const root = path.join(CLAUDE_DIR, 'projects');
  const found = [];
  const dirs = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const dir of dirs.filter((d) => d.isDirectory())) {
    for (const name of await fs.readdir(path.join(root, dir.name)).catch(() => [])) {
      const id = name.slice(0, -6);
      if (!name.endsWith('.jsonl') || !UUID.test(id)) continue;
      const file = path.join(root, dir.name, name);
      try {
        const { mtimeMs, size } = await fs.stat(file);
        let hit = cache.get(file);
        if (hit?.mtimeMs !== mtimeMs) {
          hit = { mtimeMs, info: describe(records(await readEnds(file, size)), dir.name) };
          cache.set(file, hit);
        }
        if (hit.info.cwd) found.push({ id, updatedAt: mtimeMs, ...hit.info });
      } catch { /* removed while we were reading */ }
    }
  }
  return found.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export async function liveSessions() {
  const dir = path.join(CLAUDE_DIR, 'sessions');
  const live = [];
  for (const name of await fs.readdir(dir).catch(() => [])) {
    if (!/^\d+\.json$/.test(name)) continue;
    try {
      const s = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
      if (s.sessionId && alive(s.pid)) {
        live.push({ pid: s.pid, id: s.sessionId, name: s.name || '', status: s.status || 'idle', cwd: s.cwd });
      }
    } catch { /* being rewritten; next poll gets it */ }
  }
  return live;
}
