"""Jarvis: say "Hey Jarvis" and talk to one Claude agent that looks after this PC.

Run with --open to also open the page. A second start only opens the page.
"""
import ctypes
import json
import os
import queue
import re
import sys
import threading
import time
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from brain import HERE, HOME, Brain
from voice import Ears, Mouth, after_name, speakable

PORT = int(os.environ.get('JARVIS_PORT', 4318))
URL = f'http://127.0.0.1:{PORT}'
DATA = Path(os.environ.get('JARVIS_DATA', HERE / 'data'))
DEFAULTS = {'voice': 'Microsoft Mark', 'speed': 1.1, 'mic': True, 'updates': True, 'follow': True, 'model': 'sonnet', 'language': 'en', 'session': None}
MODELS = ('haiku', 'sonnet', 'opus')
GOODBYE = re.compile(r"\W*(?:(?:okay|ok|no|alright)\W+)?(?:thanks?(?: you)?(?: (?:so|very) much)?|that'?s (?:all|it)|that is all|good ?bye|bye(?: bye)?|stop listening|go to sleep|you)(?:,? (?:jarvis|sir))?\W*", re.I)


def running(pid):
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = ctypes.c_void_p
    handle = kernel.OpenProcess(0x1000, False, pid)
    if not handle:
        return False
    code = ctypes.c_ulong()
    kernel.GetExitCodeProcess(ctypes.c_void_p(handle), ctypes.byref(code))
    kernel.CloseHandle(ctypes.c_void_p(handle))
    return code.value == 259


def claude_sessions(own=None):
    """Claude Code's own record of which sessions are open and what they are doing."""
    found = []
    for file in (HOME / '.claude' / 'sessions').glob('*.json'):
        try:
            s = json.loads(file.read_text('utf8'))
            if s['sessionId'] != own and s.get('kind') == 'interactive' and s.get('entrypoint') == 'cli' and running(s['pid']):
                found.append({'id': s['sessionId'], 'name': s.get('name') or 'Unnamed session', 'status': s.get('status', 'idle')})
        except (OSError, ValueError, KeyError):
            pass  # being rewritten; the next look gets it
    return sorted(found, key=lambda s: s['name'].lower())


def latest_words(session_id, length=300):
    """The last thing Claude said in a session, so that status questions need no searching."""
    for file in (HOME / '.claude' / 'projects').glob(f'*/{session_id}.jsonl'):
        try:
            with open(file, 'rb') as f:
                f.seek(max(0, file.stat().st_size - 400_000))
                lines = f.read().decode('utf8', 'replace').split('\n')
        except OSError:
            return ''
        for line in reversed(lines):
            try:
                record = json.loads(line)
                if record['type'] == 'assistant' and not record.get('isSidechain'):
                    for block in reversed(record['message']['content']):
                        if block['type'] == 'text' and block['text'].strip():
                            return re.sub(r'\s+', ' ', block['text']).strip()[:length]
            except (ValueError, KeyError, TypeError):
                pass  # cut line, or another kind of record
    return ''


def news(known, now, clock):
    """What to tell the user about sessions. `known` remembers each status and when it began."""
    texts = []
    for s in now:
        old, began = known.get(s['id'], (None, clock))
        if old == s['status']:
            continue
        known[s['id']] = (s['status'], clock)
        if old and s['status'] == 'waiting':
            texts.append(f"Sir, {s['name']} needs you.")
        elif old == 'busy' and s['status'] == 'idle' and clock - began > 30:
            texts.append(f"Sir, {s['name']} has finished.")
    return texts


def pick(answer, options):
    """Matches a spoken or typed answer to one of the options, or returns it unchanged."""
    words = set(re.findall(r'\w+', answer.lower()))
    numbers = [{'first', '1'}, {'second', 'two', '2'}, {'third', 'three', '3'}, {'fourth', 'four', '4'}]
    if not any(words & names for names in numbers):
        numbers[0].add('one')  # "the second one" does not mean the first
    scores = []
    for option, names in zip(options, numbers):
        wanted = set(re.findall(r'\w+', option.lower()))
        scores.append(max(len(words & wanted) / max(1, len(wanted)), 0.9 if words & names and len(words) <= 4 else 0))
    best = max(scores, default=0)
    return options[scores.index(best)] if best >= 0.5 and scores.count(best) == 1 else answer


class Jarvis:
    def __init__(self):
        DATA.mkdir(parents=True, exist_ok=True)
        saved = {}
        try:
            saved = json.loads((DATA / 'data.json').read_text('utf8'))
        except (OSError, ValueError):
            pass
        self.settings = {**DEFAULTS, **saved.get('settings', {})}
        self.log = saved.get('log', [])
        self.lock = threading.RLock()
        self.watchers, self.speech = [], queue.Queue()
        self.speaking = self.listening = self.thinking = self.halted = False
        self.spoke_at, self.told = 0, {}
        self.approval = self.question = None  # what the agent is waiting for
        self.sessions, self.problem, self.retried = [], '', False
        self.mouth = Mouth()
        self.ears = Ears(self.woken, self.settings['language'])
        self.brain = Brain(self.event, self.settings['model'], self.settings['session'])
        threading.Thread(target=self._speak_loop, daemon=True).start()
        threading.Thread(target=self._watch_sessions, daemon=True).start()
        threading.Thread(target=self._get_ready, daemon=True).start()
        if self.settings['mic']:
            self.microphone(True)

    def _get_ready(self):
        """Starts the slow parts now, so the first request is as quick as the rest."""
        try:
            self.brain.warm_up()
            if self.settings['mic']:
                self.ears.load()
        except Exception as error:
            self.problem = str(error)
            self.changed()

    # --- state shown on the page

    def state(self):
        mode = ('approval' if self.approval else 'speaking' if self.speaking else 'listening' if self.listening
                else 'question' if self.question else 'thinking' if self.thinking else 'ready' if self.ears.on else 'muted')
        question = self.question and self.question['items'][self.question['at']]
        return {'mode': mode, 'mic': self.ears.on, 'settings': self.settings, 'voices': self.mouth.voices, 'models': MODELS,
                'log': self.log[-80:], 'approval': self.approval, 'question': question, 'sessions': self.sessions, 'problem': self.problem}

    def changed(self, save=False):
        with self.lock:
            if save:
                if self.brain.used:
                    self.settings['session'] = self.brain.session_id
                part = DATA / 'data.tmp'
                part.write_text(json.dumps({'settings': self.settings, 'log': self.log[-200:]}), 'utf8')
                part.replace(DATA / 'data.json')
            state = json.dumps(self.state())
            for watcher in list(self.watchers):
                watcher.put(state)

    def note(self, who, text):
        self.log.append({'who': who, 'text': text, 'at': int(time.time())})
        self.changed(save=True)

    # --- mouth

    def say(self, text, listen_after=False):
        self.speech.put((speakable(text), listen_after))

    def _speak_loop(self):
        while True:
            text, listen_after = self.speech.get()
            while self.listening:
                time.sleep(0.1)
            if text:
                self.speaking = True
                self.changed()
                try:
                    self.mouth.say(text, self.settings['voice'], self.settings['speed'])
                except Exception as error:
                    self.problem = f'I could not speak: {error}'
                time.sleep(0.3)  # let the echo fade before listening again
                self.speaking, self.spoke_at = False, time.time()
                self.changed()
            if listen_after and self.ears.on and self.speech.empty() and not self.approval and (self.question or not self.thinking):
                threading.Thread(target=self.listen, args=(0, 8), daemon=True).start()

    # --- ears

    def microphone(self, on):
        self.problem = ''
        try:
            self.ears.open() if on else self.ears.close()
        except Exception as error:
            self.ears.close()
            self.problem = f'The microphone did not open: {error}'
        self.settings['mic'] = on
        self.changed(save=True)

    def woken(self, seconds):
        quiet = time.time() - self.spoke_at
        if not self.speaking and not self.listening and quiet > 1.5:  # never take its own voice for the user's
            threading.Thread(target=self.listen, args=(min(seconds + 1.5, quiet), 7), daemon=True).start()

    def listen(self, back, wait):
        """Hears one request. With back > 0 it must contain the name, which filters out false alarms."""
        with self.lock:
            if self.listening or not self.ears.on:
                return
            self.listening = True
        self.changed()
        heard = ''
        try:
            threading.Thread(target=self.ears.load, daemon=True).start()
            if not back:
                self.ears.ring.clear()
            audio = self.ears.record(back, wait)
            heard = self.ears.transcribe(audio, ', '.join(['Jarvis', 'Claude', *(s['name'] for s in self.sessions)])) if audio is not None else ''
        except Exception as error:
            self.problem = f'I could not hear that: {error}'
        self.listening = False
        self.changed()
        named = after_name(heard)
        if named is None and (back or not re.search(r'\w', heard)):
            return
        if not back and not self.question and GOODBYE.fullmatch(heard):
            return  # the conversation is over: wait for the name again
        if named == '':
            return self.say('Yes, sir?', listen_after=True)
        # while it keeps listening, "Hey Jarvis, ..." also works but is not needed
        text = named if named and (back or re.match(r'\W*(?:(?:hey|hi|hello|ok|okay)\W+)?j[ae]r?v', heard, re.I)) else heard
        self.request(text)

    # --- requests and answers

    def request(self, text):
        self.note('you', text)
        if self.approval:
            if re.match(r"\W*(no|nope|don't|do not|cancel|stop)\b", text, re.I):
                return self.decide(self.approval['id'], False)
            return self.say('That one needs your click on the screen, sir.')
        if re.fullmatch(r'\W*(stop|cancel|never ?mind|be quiet)\W*', text, re.I):
            return self.halt()
        if self.question:
            return self.reply_to_question(text)
        self.thinking = True
        self.changed()
        sessions = []
        for s in self.sessions:
            said = latest_words(s['id'])
            sessions.append(f"{s['name']} [{s['id']}]: {s['status']}" + (f'. Last said: "{said}"' if said != self.told.get(s['id']) else ''))
            self.told[s['id']] = said
        self.sent = (f"[{time.strftime('%A %d %B %Y, %H:%M')}. Claude sessions: {'; '.join(sessions) or 'none open'}]\n{text}")
        self.brain.ask(self.sent)
        self.changed(save=True)

    def decide(self, request_id, allow):
        with self.lock:
            waiting = self.approval
            if not waiting or waiting['id'] != request_id:
                return
            self.approval = None
        self.brain.answer(request_id, {'behavior': 'allow', 'updatedInput': waiting['input']} if allow
                          else {'behavior': 'deny', 'message': 'The user said no. Do not try another way.'})
        self.note('event', ('Allowed: ' if allow else 'Refused: ') + waiting['title'])

    def ask_next(self):
        item = self.question['items'][self.question['at']]
        labels = [o['label'] for o in item['options']]
        self.note('jarvis', item['question'])
        spoken = f"{', '.join(labels[:-1])}, or {labels[-1]}?" if len(labels) > 1 else ''
        self.say(f"{item['question']} {spoken}", listen_after=True)

    def reply_to_question(self, text):
        asked = self.question
        item = asked['items'][asked['at']]
        asked['answers'][item['question']] = pick(text, [o['label'] for o in item['options']])
        if asked['at'] + 1 < len(asked['items']):
            asked['at'] += 1
            return self.ask_next()
        self.question = None
        self.brain.answer(asked['id'], {'behavior': 'allow', 'updatedInput': {**asked['input'], 'answers': asked['answers']}})
        self.changed()

    def hush(self):
        while not self.speech.empty():
            self.speech.get_nowait()
        self.mouth.stop()

    def halt(self):
        self.hush()
        if not self.thinking:
            return
        self.halted = True  # stay quiet until the stopped work has ended
        for waiting in filter(None, (self.approval, self.question)):
            self.brain.answer(waiting['id'], {'behavior': 'deny', 'message': 'The user pressed Stop.'})
        self.brain.interrupt()
        self.thinking, self.approval, self.question = False, None, None
        self.note('event', 'Stopped')

    # --- what the brain sends

    def event(self, message):
        kind = message.get('type')
        if kind == 'assistant' and not message.get('parent_tool_use_id'):
            for block in message['message']['content']:
                if block['type'] == 'text' and block['text'].strip():
                    self.note('jarvis', block['text'].strip())
                    if not self.halted:
                        self.say(block['text'])
                elif block['type'] == 'tool_use' and block['name'] not in ('AskUserQuestion', 'ToolSearch'):
                    data = block['input']
                    about = next((data[k] for k in ('description', 'file_path', 'query', 'pattern') if data.get(k)), block['name'])
                    self.note('event', str(about)[:160])
        elif kind == 'control_request' and message['request'].get('subtype') == 'can_use_tool':
            self.permission(message['request_id'], message['request'])
        elif kind == 'control_cancel_request':
            if self.approval and self.approval['id'] == message.get('request_id'):
                self.approval = None
            if self.question and self.question['id'] == message.get('request_id'):
                self.question = None
            self.changed()
        elif kind == 'result':
            self.brain.used = True
            self.thinking = self.retried = False
            stopped, self.halted = self.halted, False
            if message.get('is_error') and not stopped and message.get('subtype') != 'error_during_execution':
                text = str(message.get('result') or message.get('subtype'))
                self.note('event', text)
                self.say(f'Sir, Claude reported a problem. {text}')
            elif self.settings['follow'] and not stopped:
                self.say('', listen_after=True)  # keep the conversation going
            self.changed()
        elif kind == 'exit':
            waiting = self.thinking
            self.thinking, self.halted, self.approval, self.question = False, False, None, None
            if not self.retried and 'No conversation found' in message['error']:
                self.retried, self.brain.session_id = True, None  # the old conversation is gone: start a new one
                self.note('event', 'The earlier conversation could not be found, so this is a new one.')
                if not waiting:
                    return self.brain.warm_up()
                self.thinking = True
                return self.brain.ask(self.sent)
            self.note('event', f"Claude stopped. {message['error']}".strip())
            self.say('Sir, my connection to Claude stopped. Ask me again and I will restart it.')

    def permission(self, request_id, request):
        data = request['input']
        if request['tool_name'] == 'AskUserQuestion':
            self.question = {'id': request_id, 'input': data, 'items': data['questions'], 'at': 0, 'answers': {}}
            return self.ask_next()
        if self.approval:  # one decision at a time
            return self.brain.answer(request_id, {'behavior': 'deny', 'message': 'Another approval is open. Ask for one at a time.'})
        title = str(request.get('description') or data.get('description') or f"Use {request.get('display_name') or request['tool_name']}")
        detail = data.get('command') or json.dumps(data, indent=2, ensure_ascii=False)
        self.approval = {'id': request_id, 'title': title, 'detail': detail, 'input': data, 'reason': request.get('decision_reason') or ''}
        self.say(f'Sir, I need your approval on the screen. {title[:150]}')
        self.note('event', f'Needs your click: {title}')

    # --- updates about other sessions

    def _watch_sessions(self):
        known = {}
        while True:
            now = claude_sessions(self.brain.session_id)
            for text in news(known, now, time.time()):
                if self.settings['updates']:
                    self.note('jarvis', text)
                    self.say(text)
            if now != self.sessions:
                self.sessions = now
                self.changed()
            self.ears.unload_if_idle()
            if self.ears.stalled() and not self.listening:
                self.ears.close()
                self.microphone(True)
            time.sleep(4)

    def set(self, key, value):
        if key == 'voice' and value in self.mouth.voices or key in ('updates', 'follow') and isinstance(value, bool) \
                or key == 'speed' and isinstance(value, (int, float)) and 0.5 <= value <= 2:
            self.settings[key] = value
        elif key == 'model' and value in MODELS and value != self.settings['model']:
            self.settings[key] = self.brain.model = value
            self.brain.stop()  # the next request resumes the conversation with the new model
            self.thinking, self.approval, self.question = False, None, None
        self.changed(save=True)
        if key in ('voice', 'speed'):
            self.say('This is how I sound, sir.')

    def quit(self):
        self.ears.close()
        self.hush()
        self.mouth.close()
        self.brain.stop()
        threading.Timer(0.3, os._exit, (0,)).start()


class Page(BaseHTTPRequestHandler):
    app = None
    hosts = {f'127.0.0.1:{PORT}', f'localhost:{PORT}'}

    def log_message(self, *_):
        pass

    def reply(self, code, body=b'{}', kind='application/json'):
        self.send_response(code)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Frame-Options', 'DENY')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.headers.get('Host') not in self.hosts:
            return self.reply(403)
        if self.path == '/':
            return self.reply(200, (HERE / 'page.html').read_bytes(), 'text/html; charset=utf-8')
        if self.path == '/api/ping':
            return self.reply(200, b'{"app":"jarvis"}')
        if self.path != '/api/events':
            return self.reply(404)
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        mine = queue.Queue()
        mine.put(json.dumps(self.app.state()))
        self.app.watchers.append(mine)
        try:
            while True:
                try:
                    data = f'data: {mine.get(timeout=15)}\n\n'
                except queue.Empty:
                    data = ': still here\n\n'
                self.wfile.write(data.encode())
                self.wfile.flush()
        except OSError:
            pass
        finally:
            self.app.watchers.remove(mine)

    def do_POST(self):
        # Host blocks DNS rebinding, Origin blocks other websites.
        origin = (self.headers.get('Origin') or '').replace('http://', '', 1)
        if self.headers.get('Host') not in self.hosts or origin not in self.hosts:
            return self.reply(403)
        app = self.app
        try:
            data = json.loads(self.rfile.read(min(int(self.headers.get('Content-Length') or 0), 100_000)) or b'{}')
            actions = {
                '/api/ask': lambda: data['text'].strip() and app.request(data['text'].strip()),
                '/api/decide': lambda: app.decide(data['id'], data['allow'] is True),
                '/api/mic': lambda: app.microphone(data['on'] is True),
                '/api/halt': app.halt,
                '/api/set': lambda: app.set(data['key'], data['value']),
                '/api/quit': app.quit,
            }
            if self.path not in actions:
                return self.reply(404)
            actions[self.path]()
        except (KeyError, ValueError, TypeError, AttributeError) as error:
            return self.reply(400, json.dumps({'error': str(error)}).encode())
        except Exception as error:
            app.problem = str(error)
            app.changed()
            return self.reply(500, json.dumps({'error': str(error)}).encode())
        self.reply(200)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False  # on Windows this would let two copies run at once


def main():
    show = '--open' in sys.argv
    try:
        with urllib.request.urlopen(f'{URL}/api/ping', timeout=3) as r:
            already = json.load(r).get('app') == 'jarvis'
    except (OSError, ValueError):
        already = False
    if already:
        return show and webbrowser.open(URL)
    if sys.stdout is None:  # started without a window
        DATA.mkdir(parents=True, exist_ok=True)
        sys.stdout = sys.stderr = open(DATA / 'jarvis.log', 'w', encoding='utf8', buffering=1)
    server = Server(('127.0.0.1', PORT), Page)
    Page.app = Jarvis()
    if show:
        webbrowser.open(URL)
    server.serve_forever()


if __name__ == '__main__':
    main()
