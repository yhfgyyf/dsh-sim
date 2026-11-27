"""Bake Xixi's original Mandarin character voices. Only the MP3s ship to DSH."""
import argparse
import json
import random
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from omnivoice import OmniVoice

assets = Path(__file__).resolve().parents[1] / 'assets' / 'voices'
parser = argparse.ArgumentParser()
parser.add_argument('--model', required=True, help='Path to a local k2-fsa/OmniVoice checkpoint')
parser.add_argument('--output', type=Path, default=assets)
args = parser.parse_args()
model = OmniVoice.from_pretrained(args.model, device_map='mps', dtype=torch.float16)
lines = json.loads((assets / 'lines.json').read_text())
# Each cast member has a generated reference performance to anchor its five lines.
cast = {
    'bubble': (318, '女，儿童，极高音调', '我是小鲸鱼汐汐。咦？我发现线索啦！一起去看看吧！', 1.04),
    'cotton': (173, '女，儿童，高音调', '嘘，小贝壳睡着啦。让我轻轻地告诉你一个小秘密吧。', .94),
    'bell': (672, '女，儿童，极高音调', '叮咚！小鲸鱼来啦！找到闪闪发光的珍珠喽！', 1.10),
}

def seed(value):
    random.seed(value)
    np.random.seed(value)
    torch.manual_seed(value)

with tempfile.TemporaryDirectory() as tmp:
    for style, (number, direction, audition, speed) in cast.items():
        seed(number)
        data = model.generate(text=audition, language='Chinese', instruct=direction)[0]
        ref = model.create_voice_clone_prompt((torch.from_numpy(data), model.sampling_rate), audition)
        target = args.output / style
        target.mkdir(parents=True, exist_ok=True)
        for i,(kind,line) in enumerate(lines[style].items()):
            if kind == 'name':
                continue
            seed(number + i)
            audio = model.generate(text=line, voice_clone_prompt=ref, language='Chinese', speed=speed)[0]
            wav = Path(tmp) / 'line.wav'
            sf.write(wav, audio, model.sampling_rate)
            subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', str(wav), '-af',
                            'loudnorm=I=-18:TP=-1.5:LRA=7', '-ar', '24000', '-ac', '1',
                            '-b:a', '72k', str(target / (kind + '.mp3'))], check=True)
            print(style, kind, round(len(audio)/model.sampling_rate, 2), flush=True)
