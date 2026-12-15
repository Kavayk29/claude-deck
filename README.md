# Claude Deck

All your Claude Code sessions and terminals on one screen, in your browser.

- Open several Claude Code sessions and plain terminals side by side, and resize them by dragging.
- See at a glance which session is working, which needs you, and which is done.
- Resume saved conversations, or bring in a session running in another window.
- Talk instead of typing: your words appear as you speak, and saying "send" sends them.
- Everything runs on your own computer. Nothing is sent anywhere except what Claude Code itself sends.

Works on Windows, macOS and Linux. Voice input is optional.

## Install

### 1. What you need first

| Needed | Why | Get it |
| --- | --- | --- |
| **Node.js 20 or newer** | Runs the deck | https://nodejs.org (the LTS version) |
| **Git** | To clone this repository | https://git-scm.com/downloads |
| **Claude Code**, signed in | The sessions the deck manages | https://docs.claude.com/en/docs/claude-code/setup, then run `claude` once and sign in |
| Python 3.9 to 3.13 (3.11 or 3.12 is best) | Only for voice input | https://www.python.org/downloads |

On **Linux**, also install build tools, because one package is compiled during install:
`sudo apt install -y build-essential python3` (or your distribution's equivalent).
Windows and macOS need nothing extra.

Check them in a terminal:

```
node --version
git --version
claude --version
```

### 2. Clone and set up

```
git clone https://github.com/Kavayk29/claude-deck.git
cd claude-deck
npm run setup
```

`npm run setup` checks Node.js and Claude Code, installs the packages and, on Windows, puts a **Claude Deck**
shortcut on your desktop. It is safe to run again.

### 3. Voice input (optional)

```
npm run setup-voice
```

This makes a Python environment in `voice/.venv`, installs the speech recogniser and downloads its model, about
1 GB in all. It takes a few minutes, once. On a PC with an NVIDIA graphics card, speech is turned into text in a
fraction of a second (see [Faster voice with an NVIDIA card](#faster-voice-with-an-nvidia-card)). Without one it
uses the processor, which is slower but works.

### 4. Start it

- **Windows:** double-click **Claude Deck** on your desktop (or `Claude Deck.cmd` in this folder).
- **Any system:** run `npm start` in this folder.

It opens http://127.0.0.1:4317 in your browser and keeps running in the background, even when the browser is
closed. Open that address again to get back to it. **Quit deck** (top right) stops it and every terminal in it.
Conversations are saved by Claude Code, so you can resume them afterwards.

## Use

- **New Claude / New terminal** opens one in the folder you type.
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
| Alt+M | Start or stop voice input in the current terminal |
| Shift+Enter | New line in Claude |
| Ctrl+C with text selected | Copy |
| Ctrl+V | Paste |

### Voice input

Click 🎤 on a terminal (or press Alt+M in it) and speak. The first time, the browser asks to use your microphone:
allow it. Your words are typed as you speak and corrected as more is heard. Nothing is sent until you say
**"send"** (also at the end of a sentence: "...and fix the bug, send").

| Say | What happens |
| --- | --- |
| "send" | Presses Enter |
| "stop" | Stops listening and keeps the text |
| "cancel" | Removes what was typed by voice |
| "scratch that" | Removes the last sentence |

Clicking 🎤 again also stops it, and it stops by itself after 30 seconds of silence. The audio is never saved or sent
anywhere. English only. The first use after the deck starts takes a few seconds longer while the model loads.

To help it spell names it keeps getting wrong, put them in `voice/hotwords.txt`, one per line or comma-separated
(this file is yours and is not committed). Restart the deck afterwards.

#### Faster voice with an NVIDIA card

Voice input uses an NVIDIA card when the CUDA 12 libraries (cuBLAS and cuDNN 9) can be found:

- **Windows:** it looks for them in an installed PyTorch with CUDA 12 (in Miniconda, Anaconda or a python.org
  Python). If yours are elsewhere, set the `VOICE_CUDA` environment variable to the folder holding
  `cublas64_12.dll`, then restart the deck.
- **Linux:** install CUDA 12 and cuDNN 9, or run
  `voice/.venv/bin/pip install nvidia-cublas-cu12 nvidia-cudnn-cu12` and add their `lib` folders to `LD_LIBRARY_PATH`.
- **macOS:** uses the processor.

If the card cannot be used, `deck.log` says `using the processor` with the reason.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| The page does not load | Start the deck (shortcut or `npm start`). If it still fails, read `deck.log` in this folder. |
| "Claude Code was not found" | Install Claude Code and make sure `claude --version` works in a new terminal. |
| `npm run setup` fails on Linux | Install the build tools (step 1), then run it again. |
| Port 4317 is taken | Set the `PORT` environment variable to another port before starting. |
| Changes to the code don't show | Press F5 for changes under `public/`. For `server.js`, click **Quit deck** and start it again. |
| 🎤 says voice input is not set up | Run `npm run setup-voice`, then try again. No restart is needed. |
| 🎤 does nothing or hears nothing | Press F5. Check the microphone is allowed for 127.0.0.1 in the browser (padlock icon) and in your system's privacy settings. |
| Voice is slow | It is using the processor. See [Faster voice with an NVIDIA card](#faster-voice-with-an-nvidia-card). |

## Update

```
git pull
npm run setup
```

Then click **Quit deck** and start it again.

## Uninstall

Click **Quit deck**, delete this folder, and on Windows delete the **Claude Deck** desktop shortcut. The speech model
is cached in `~/.cache/huggingface/hub/models--Systran--faster-whisper-small`; delete that too to free about 480 MB.
Your Claude Code conversations are not touched.

## Safety

The server only listens on your own computer (127.0.0.1) and rejects requests from other websites. It has no login,
so **do not expose the port to a network**: anyone who reaches it can run commands as you.

Session names and status come from files Claude Code keeps in `~/.claude`. Their format is internal to Claude Code
and an update could change it.

## How it works

| File | What it does |
| --- | --- |
| `server.js` | Local web server: starts terminals with node-pty and streams them over a WebSocket |
| `sessions.js` | Reads Claude Code's saved sessions and the status of running ones from `~/.claude` |
| `launch.js` | Starts the server in the background if needed, then opens the browser |
| `public/` | The page: xterm.js terminals, layout, resizing and voice input |
| `voice/transcribe.py` | Speech to text on your computer, with faster-whisper |
| `setup.js` | The setup behind `npm run setup` and `npm run setup-voice` |

## Develop

`npm test` runs the tests. `npm run dev` runs the server in the foreground. Set `PORT` to use another port.

## License

[MIT](LICENSE)
