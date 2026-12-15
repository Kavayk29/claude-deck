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

## Voice input

Click 🎤 on a terminal (or press Alt+M in it) and speak. It stops when you pause, turns your speech into text on this
PC and types it into that terminal. Tick **Send after speaking** to press Enter as well; otherwise check the text and
press Enter yourself. The audio is never saved or sent anywhere. English only.

Setup, once: in `voice/`, run `py -3.11 -m venv .venv` and `.venv\Scripts\pip install -r requirements.txt`. The first
use downloads the speech model (about 480 MB). It uses an NVIDIA card if a Python on this PC has PyTorch with CUDA 12
(or set `VOICE_CUDA` to the folder with `cublas64_12.dll`), and the processor otherwise.

## Safety

The server only listens on this computer and rejects requests from other websites. It has no login, so do not
expose the port to a network: anyone who reaches it can run commands as you.

Session names and status come from files Claude Code keeps in `~/.claude`. Their format is internal to Claude Code
and an update could change it.

## Develop

`npm test` runs the tests. Set `PORT` to use another port.
