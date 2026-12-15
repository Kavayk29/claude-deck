"""Turns speech into text for Claude Deck, on this PC. Audio is never saved or sent anywhere.

Reads lines of base64 16 kHz mono 16-bit audio on stdin and answers each with a line of JSON.
"""
import base64
import json
import os
import sys
from pathlib import Path

import numpy as np


def graphics_card():
    """On Windows, makes the NVIDIA libraries that come with PyTorch usable, if any Python here has them.
    Elsewhere CUDA is found the usual way. Returns whether an NVIDIA card can be used."""
    if os.name == 'nt':
        places = [os.environ.get('VOICE_CUDA', '')] + [str(p) for pattern in ('miniconda3', 'anaconda3', 'AppData/Local/Programs/Python/Python3*')
                                                       for p in Path.home().glob(f'{pattern}/Lib/site-packages/torch/lib')]
        for place in places:
            if place and os.path.exists(os.path.join(place, 'cublas64_12.dll')):
                os.add_dll_directory(place)
                os.environ['PATH'] = place + os.pathsep + os.environ['PATH']
                break
    import ctranslate2
    return ctranslate2.get_cuda_device_count() > 0


def load():
    from faster_whisper import WhisperModel
    try:
        if not graphics_card():
            raise RuntimeError('no NVIDIA card')
        model = WhisperModel('small', device='cuda', compute_type='int8_float16')
        list(model.transcribe(np.zeros(16000, 'float32'), language='en')[0])  # the first run is slow: do it now
        return model
    except Exception as error:
        print(f'using the processor: {error}', file=sys.stderr, flush=True)
        return WhisperModel('small', device='cpu', compute_type='int8', cpu_threads=min(6, os.cpu_count() or 4))


def hotwords():
    """Names the model should expect. Add your own, comma-separated, in voice/hotwords.txt (not committed)."""
    words = ['Claude', 'Claude Code']
    extra = Path(__file__).with_name('hotwords.txt')
    if extra.exists():
        words += [w.strip() for w in extra.read_text(encoding='utf-8').replace('\n', ',').split(',') if w.strip()]
    return ', '.join(words)


def main():
    model = load()
    hints = hotwords()
    print(json.dumps({'ready': True}), flush=True)
    for line in sys.stdin:
        try:
            audio = np.frombuffer(base64.b64decode(line), dtype=np.int16).astype('float32') / 32768
            segments, _ = model.transcribe(audio, language='en', beam_size=3, vad_filter=True, condition_on_previous_text=False,
                                           hotwords=hints)
            text = ' '.join(s.text.strip() for s in segments if s.avg_logprob > -1.1).strip()
            print(json.dumps({'text': text}), flush=True)
        except Exception as error:
            print(json.dumps({'error': str(error)}), flush=True)


if __name__ == '__main__':
    main()
