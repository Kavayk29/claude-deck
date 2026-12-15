// One-time setup after cloning. Uses only what comes with Node, so it runs before `npm install`.
//   node setup.js           install packages, check Claude Code, make a desktop shortcut on Windows
//   node setup.js --voice   also set up voice input (needs Python 3.9 to 3.13, downloads about 1 GB)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = import.meta.dirname;
const WIN = process.platform === 'win32';
const voiceOnly = process.argv.includes('--voice-only');
const withVoice = voiceOnly || process.argv.includes('--voice');

const step = (text) => console.log(`\n> ${text}`);
// npm and claude can be .cmd files on Windows, which only start through a shell. Nothing else uses one,
// so the quotes in other arguments arrive intact.
const needsShell = (cmd) => WIN && (cmd === 'npm' || cmd === 'claude');
// Through a shell, the command goes as one line; these arguments are fixed and hold no spaces or quotes.
const spawnIt = (cmd, args, options) => (options.shell ? spawnSync([cmd, ...args].join(' '), options) : spawnSync(cmd, args, options));
const fail = (text) => { console.error(`\n${text}`); process.exit(1); };
function run(cmd, args, options = {}) {
  const result = spawnIt(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: needsShell(cmd), ...options });
  return result.status === 0;
}
const output = (cmd, args) => {
  const result = spawnIt(cmd, args, { encoding: 'utf8', shell: needsShell(cmd) });
  return result.status === 0 ? `${result.stdout}${result.stderr}`.trim() : null;
};

function basics() {
  step('Checking Node.js');
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) fail(`Claude Deck needs Node.js 20 or newer. This is ${process.version}. Get it from https://nodejs.org`);
  console.log(`Node.js ${process.version}: OK`);

  step('Checking Claude Code');
  const version = output('claude', ['--version']);
  if (version) console.log(`Claude Code ${version}: OK`);
  else console.log('Claude Code was not found. Install it (https://docs.claude.com/en/docs/claude-code/setup) and run `claude`\n'
    + 'once to sign in. The deck still opens plain terminals without it.');

  step('Installing packages');
  if (!run('npm', ['install'])) {
    fail('npm install failed. On Linux, node-pty needs build tools first: sudo apt install -y build-essential python3\n'
      + 'On macOS: xcode-select --install. Then run this again.');
  }
}

function shortcut() {
  if (!WIN) return;
  step('Making a desktop shortcut');
  const script = `
    $desktop = [Environment]::GetFolderPath('Desktop')
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop 'Claude Deck.lnk'))
    $s.TargetPath = $env:DECK_CMD
    $s.WorkingDirectory = $env:DECK_ROOT
    $s.IconLocation = $env:DECK_ICON + ',0'
    $s.WindowStyle = 7
    $s.Description = 'Start Claude Deck and open it in the browser'
    $s.Save()`;
  const env = { ...process.env, DECK_ROOT: ROOT, DECK_CMD: path.join(ROOT, 'Claude Deck.cmd'), DECK_ICON: path.join(ROOT, 'icon.ico') };
  if (run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env, shell: false })) console.log('"Claude Deck" is on your desktop.');
  else console.log('Could not make the shortcut. You can start the deck with "Claude Deck.cmd" instead.');
}

function findPython() {
  const candidates = WIN
    ? [['py', ['-3.12']], ['py', ['-3.11']], ['py', ['-3.10']], ['py', ['-3.13']], ['python', []]]
    : [['python3.12', []], ['python3.11', []], ['python3.10', []], ['python3', []], ['python', []]];
  for (const [cmd, args] of candidates) {
    const found = output(cmd, [...args, '-c', 'import sys; print("%d.%d" % sys.version_info[:2])']);
    const [major, minor] = (found?.split(/\s+/).pop() ?? '').split('.').map(Number);
    if (major === 3 && minor >= 9 && minor <= 13) return [cmd, args];
  }
  return null;
}

function voice() {
  step('Setting up voice input');
  const dir = path.join(ROOT, 'voice');
  const python = path.join(dir, '.venv', WIN ? 'Scripts/python.exe' : 'bin/python');
  if (!fs.existsSync(python)) {
    const found = findPython();
    if (!found) fail('Voice input needs Python 3.9 to 3.13 (3.11 or 3.12 is best). Get it from https://www.python.org/downloads\n'
      + 'then run: npm run setup-voice');
    const [cmd, args] = found;
    if (!run(cmd, [...args, '-m', 'venv', '.venv'], { cwd: dir })) fail('Could not create voice/.venv.');
  }
  if (!run(python, ['-m', 'pip', 'install', '--upgrade', 'pip'], { cwd: dir })
    || !run(python, ['-m', 'pip', 'install', '-r', 'requirements.txt'], { cwd: dir })) fail('Installing the speech packages failed.');

  step('Downloading the speech model (about 480 MB, once)');
  if (!run(python, ['-c', "from faster_whisper import WhisperModel; WhisperModel('small', device='cpu', compute_type='int8')"], { cwd: dir })) {
    console.log('The download did not finish. It will try again the first time you use voice input.');
  }
  console.log('Voice input is ready. Click 🎤 on a terminal, or press Alt+M in it.');
}

if (!voiceOnly) {
  basics();
  shortcut();
}
if (withVoice) voice();

if (!voiceOnly) console.log(`\nDone. Start the deck with ${WIN ? 'the "Claude Deck" shortcut on your desktop, or ' : ''}npm start`);
if (!withVoice) console.log('For voice input as well, run: npm run setup-voice');
