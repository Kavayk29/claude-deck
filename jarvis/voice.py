"""Ears and mouth. Everything here runs on this PC: no audio leaves it or is saved."""
import base64
import io
import os
import re
import subprocess
import threading
import time
import wave
from collections import deque
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
RATE = 16000
WAKE_SURE = 0.5
UNLOAD_AFTER = 1800
NAME = re.compile(r"\b(?:jarvis|jarvi|jervis|jarves|jarvas|javis|jarvish|jar ?vis|charvis|garvis|jarvis's)\b[\s,.!?]*", re.I)


def powershell(script, *args):
    return subprocess.Popen(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(HERE / script), *args],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                            creationflags=subprocess.CREATE_NO_WINDOW)


def graphics_card():
    """Makes the NVIDIA libraries that come with PyTorch usable, if any Python here has them."""
    places = [os.environ.get('JARVIS_CUDA', '')] + [str(p) for pattern in ('miniconda3', 'anaconda3', 'AppData/Local/Programs/Python/Python3*')
                                                    for p in Path.home().glob(f'{pattern}/Lib/site-packages/torch/lib')]
    for place in places:
        if place and os.path.exists(os.path.join(place, 'cublas64_12.dll')):
            os.add_dll_directory(place)
            os.environ['PATH'] = place + os.pathsep + os.environ['PATH']
            return True
    return False


def after_name(text):
    """What was said after "Jarvis", or None if the name is not there."""
    found = NAME.search(text)
    return text[found.end():].strip() if found else None


class Ears:
    """Keeps the last 20 seconds in memory so a request said together with the name is not cut off."""

    def __init__(self, on_wake, language='en'):
        self.on_wake, self.language = on_wake, language
        self.ring = deque(maxlen=200)  # 100 ms blocks
        self.taken = 0
        self.stream = self.wake = self.model = None
        self.used = 0
        self.model_lock = threading.Lock()

    @property
    def on(self):
        return self.stream is not None

    def open(self):
        import sounddevice as sd
        if self.on:
            return
        self.stream = sd.InputStream(samplerate=RATE, channels=1, dtype='float32', blocksize=RATE // 10, callback=lambda data, *_: self.hear(data[:, 0].copy()))
        self.stream.start()
        self.wake = powershell('wake.ps1', '-Parent', str(os.getpid()))
        threading.Thread(target=self._wait_for_name, args=(self.wake,), daemon=True).start()

    def close(self):
        stream, self.stream = self.stream, None
        wake, self.wake = self.wake, None
        if stream:
            stream.close()
        if wake:
            wake.kill()
        self.ring.clear()

    def stalled(self):
        """True if the microphone went quiet for good, for example after the PC slept."""
        before, self.checked = getattr(self, 'checked', -1), self.taken
        return self.on and (before == self.taken or self.wake.poll() is not None)

    def hear(self, block):
        self.ring.append(block)
        self.taken += 1

    def _wait_for_name(self, process):
        for line in process.stdout:
            parts = line.split()
            if parts and parts[0] == 'WAKE' and float(parts[1]) >= WAKE_SURE:
                self.on_wake(float(parts[2]))

    def load(self):
        with self.model_lock:
            if not self.model:
                from faster_whisper import WhisperModel
                try:
                    if not graphics_card():
                        raise RuntimeError('no NVIDIA libraries')
                    self.model = WhisperModel('small', device='cuda', compute_type='int8_float16')
                    list(self.model.transcribe(np.zeros(RATE, 'float32'), language='en')[0])  # the first run is slow: do it now
                except Exception as error:
                    print('using the processor:', error, flush=True)
                    self.model = WhisperModel('small', device='cpu', compute_type='int8', cpu_threads=6)
            self.used = time.time()
            return self.model

    def unload_if_idle(self):
        if self.model and time.time() - self.used > UNLOAD_AFTER and self.model_lock.acquire(blocking=False):
            self.model = None
            self.model_lock.release()

    def record(self, back, wait, cancelled=lambda: False):
        """Records until about 1 s of silence. `back` is how many seconds already heard to include."""
        from faster_whisper.vad import VadOptions, get_speech_timestamps
        options = VadOptions(min_speech_duration_ms=120, min_silence_duration_ms=200, speech_pad_ms=0)
        first = max(0, self.taken - int(back * 10))
        started = time.time()
        last_voice, spoke = started, back > 0
        while time.time() - started < 45 and self.on and not cancelled():
            time.sleep(0.1)
            if get_speech_timestamps(np.concatenate(list(self.ring)[-5:] or [np.zeros(1600, 'float32')]), options):
                last_voice, spoke = time.time(), True
            if time.time() - last_voice > (0.5 if spoke else wait):  # the check above already covers 0.5 s
                break
            if self.taken - first > 190:  # longer than the memory: stop before losing the start
                break
        if not spoke or cancelled():
            return None
        return np.concatenate(list(self.ring)[-(self.taken - first):] or [np.zeros(1600, 'float32')])

    def transcribe(self, audio, names=''):
        segments, _ = self.load().transcribe(audio, language=self.language, beam_size=3, vad_filter=True, hotwords=names or None,
                                             condition_on_previous_text=False, no_speech_threshold=0.6)
        text = ' '.join(s.text.strip() for s in segments if s.avg_logprob > -1.1).strip()
        self.used = time.time()
        return text


def speakable(text):
    """The part of a reply that should be read aloud."""
    text = re.split(r'^\s*---\s*$', text, maxsplit=1, flags=re.M)[0]
    text = re.sub(r'```.*?(```|$)', ' ', text, flags=re.S)
    text = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', text)
    text = re.sub(r'https?://\S+', 'a link', text)
    text = re.sub(r'[*`#]+', '', text)
    text = re.sub(r'[_>|]+', ' ', text)
    text = re.sub(r'\s+', ' ', text).strip()
    if len(text) > 700:
        cut = text[:700]
        text = cut[:max(cut.rfind('. '), cut.rfind('? '), 300) + 1] + ' The rest is on your screen, sir.'
    return text


class Mouth:
    def __init__(self, play=None):
        self.process = powershell('speak.ps1')
        self.voices = self.process.stdout.readline().strip().split('|')
        self.lock = threading.Lock()
        self.play = play or self._play
        self.stopped = False

    def _play(self, samples, rate):
        import sounddevice as sd
        sd.play(samples, rate)
        sd.wait()

    def say(self, text, voice, speed):
        with self.lock:
            self.stopped = False
            self.process.stdin.write(f'{voice}|{speed}|{base64.b64encode(text.encode()).decode()}\n')
            self.process.stdin.flush()
            data = base64.b64decode(self.process.stdout.readline())
            if not data or self.stopped:
                return
            with wave.open(io.BytesIO(data)) as sound:
                samples = np.frombuffer(sound.readframes(sound.getnframes()), dtype=np.int16)
                self.play(samples.reshape(-1, sound.getnchannels()), sound.getframerate())

    def stop(self):
        import sounddevice as sd
        self.stopped = True
        sd.stop()

    def close(self):
        self.process.kill()
