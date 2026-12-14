# Claude Deck

All your Claude Code sessions and terminals on one screen.

## Start

Double-click `Claude Deck.cmd`, or run `npm install` once and then `npm start`.
It opens http://127.0.0.1:4317 and keeps running in the background, even with the browser closed.
**Quit deck** stops it and every terminal in it. Errors go to `deck.log`.
Conversations are saved by Claude Code, so you can resume them afterwards.

Needs Node.js 20 or newer and Claude Code.

## Use

- **New Claude / New terminal** opens one in the folder you typed.
- **Recent** lists saved sessions. Click one to resume it.
- **Open in other windows** lists sessions running outside the deck. An idle one can be moved here, which ends
  Claude in the other window and resumes the conversation in the deck. You can also open a separate copy.
- Tile colours: blue is working, amber needs you, green is ready, red has ended.
- Drag the gaps between terminals to change their width or height. Drag where gaps meet to change both.
  Double-click a gap to even it out. Sizes are remembered for each number of open terminals.
- Reloading the page keeps every terminal running.

| Key | Action |
| --- | --- |
| Alt+1 to Alt+9 | Go to that terminal |
| Alt+0 | Maximize or restore the current terminal |
| Shift+Enter | New line in Claude |
| Ctrl+C with text selected | Copy |
| Ctrl+V | Paste |

## Jarvis

A voice assistant in `jarvis/`: one Claude agent that watches your sessions and works on this PC (Windows only).
Say "Hey Jarvis" and your request, or type on its page at http://127.0.0.1:4318.

Setup: in `jarvis/`, run `py -3.11 -m venv .venv` and `.venv\Scripts\pip install -r requirements.txt`.
Start: `.venv\Scripts\pythonw.exe jarvis.py --open`. The first request downloads the speech model (about 480 MB).

- The name is heard by Windows' offline recognizer and speech becomes text with faster-whisper on this PC. Audio is
  never saved or sent. After "Hey Jarvis", the text of the request goes to Claude.
- After each answer it listens for 8 more seconds, so you can carry on without saying the name. "Thank you" or silence
  ends the conversation. While it listens, anyone speaking nearby can be taken for you. This can be turned off.
- Speech recognition uses an NVIDIA card if a Python on this PC has PyTorch with CUDA 12 (or set `JARVIS_CUDA` to the
  folder with `cublas64_12.dll`), and the processor otherwise.
- It runs `claude -p` in auto mode with your own login, so requests count towards your Claude limit. Spoken updates
  about sessions do not use Claude.
- `guard.py` makes deleting, sending, installing and changing settings wait for a click on the page. It recognizes
  known commands and tools; it is not a sandbox, and Claude Code's auto mode checks the rest.
- The conversation and settings are kept in `jarvis/data/`. Tests: `.venv\Scripts\python -m unittest` in `jarvis/`.

## Safety

The server only listens on this computer and rejects requests from other websites. It has no login, so do not
expose the port to a network: anyone who reaches it can run commands as you.

Session names and status come from files Claude Code keeps in `~/.claude`. Their format is internal to Claude Code
and an update could change it.

## Develop

`npm test` runs the tests. Set `PORT` to use another port.
