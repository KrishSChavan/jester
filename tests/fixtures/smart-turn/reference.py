"""Writes what Pipecat's own Python makes of a few turns, for tests/desktop-smart-turn.test.mjs to hold the port to.

  uv run --no-project --python 3.13 --with numpy --with onnxruntime \
    reference.py <_whisper_features.py from pipecat v1.19.0> <smart-turn-v3.2-cpu.onnx>

The turns are the two clips beside this (his own voice, Kokoro) and two made here from whole numbers, so JavaScript
makes them exactly the same: noise, shorter than eight seconds, and a falling tone, longer. Of each one's features
every fifth column is kept, as little-endian float32, mel by mel; and what the model said of all of them.
"""

import importlib.util
import json
import pathlib
import sys

import numpy as np
import onnxruntime as ort

here = pathlib.Path(__file__).parent
spec = importlib.util.spec_from_file_location("whisper_features", sys.argv[1])
theirs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(theirs)


def noise(count):
    out, x = [], 12345
    for _ in range(count):
        x = (x * 1103515245 + 12345) % 2147483648
        out.append((x >> 16) % 6001 - 3000)
    return np.array(out, dtype=np.int16)


def falling(count):
    out, phase = [], 0
    for i in range(count):
        phase = (phase + 9000 - i // 20) % 65536
        out.append(abs(phase - 32768) // 2 - 8192)
    return np.array(out, dtype=np.int16)


turns = {
    "noise": noise(48000),
    "falling": falling(160000),
    "whole": np.frombuffer((here / "whole.s16").read_bytes(), dtype="<i2"),
    "part": np.frombuffer((here / "part.s16").read_bytes(), dtype="<i2"),
}
session = ort.InferenceSession(sys.argv[2], providers=["CPUExecutionProvider"])
said = {}
for name, pcm in turns.items():
    audio = pcm.astype(np.float32) / 32768.0
    audio = audio[-128000:] if len(audio) > 128000 else np.pad(audio, (128000 - len(audio), 0))
    features = theirs.compute_whisper_log_mel_features(audio)
    (here / f"{name}.f32").write_bytes(features[:, ::5].astype("<f4").tobytes())
    said[name] = float(session.run(None, {"input_features": features[None]})[0][0][0])
(here / "said.json").write_text(json.dumps(said, indent=2) + "\n")
print(said)
