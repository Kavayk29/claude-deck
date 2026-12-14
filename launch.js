// Starts the server in the background if it is not already running, then opens the page.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';

const port = Number(process.env.PORT) || 4317;
const url = `http://127.0.0.1:${port}`;
const log = path.join(import.meta.dirname, 'deck.log');
const running = () => fetch(`${url}/api/state`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);

let up = await running();
if (!up) {
  const out = fs.openSync(log, 'w');
  spawn(process.execPath, ['server.js'], { cwd: import.meta.dirname, detached: true, windowsHide: true, stdio: ['ignore', out, out] }).unref();
  for (let i = 0; i < 40 && !up; i++) {
    await new Promise((r) => setTimeout(r, 250));
    up = await running();
  }
}
if (!up) {
  console.error(`Claude Deck did not start:\n\n${fs.readFileSync(log, 'utf8')}`);
  process.exit(1);
}
console.log(`Claude Deck is running at ${url}`);
if (!process.argv.includes('--no-open')) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd.exe', ['/c', 'start', '', url]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  execFile(cmd, args, () => {});
}
