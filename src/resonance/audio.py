from pathlib import Path

import numpy as np
import sounddevice as sd


def _apply_fade(samples: np.ndarray, sample_rate: int, fade_seconds: float = 0.004) -> np.ndarray:
    fade_len = max(1, int(sample_rate * fade_seconds))
    if fade_len * 2 >= len(samples):
        return samples

    envelope = np.ones_like(samples)
    ramp = np.linspace(0.0, 1.0, fade_len, endpoint=False)
    envelope[:fade_len] = ramp
    envelope[-fade_len:] = ramp[::-1]
    return samples * envelope


def sine_tone(
    frequency: float,
    duration: float,
    sample_rate: int,
    amplitude: float,
) -> np.ndarray:
    count = max(1, int(duration * sample_rate))
    t = np.arange(count, dtype=np.float32) / sample_rate
    waveform = amplitude * np.sin(2.0 * np.pi * frequency * t)
    return _apply_fade(waveform.astype(np.float32), sample_rate)


def silence(duration: float, sample_rate: int) -> np.ndarray:
    count = max(1, int(duration * sample_rate))
    return np.zeros(count, dtype=np.float32)


def write_wav(path: Path, samples: np.ndarray, sample_rate: int) -> None:
    import wave

    clipped = np.clip(samples, -1.0, 1.0)
    pcm16 = (clipped * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm16.tobytes())


def read_wav(path: Path) -> tuple[np.ndarray, int]:
    import wave

    with wave.open(str(path), "rb") as wav:
        channels = wav.getnchannels()
        sample_width = wav.getsampwidth()
        sample_rate = wav.getframerate()
        frame_count = wav.getnframes()
        raw = wav.readframes(frame_count)

    if sample_width != 2:
        raise ValueError("Only 16-bit PCM WAV files are supported")

    data = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)

    return data, sample_rate


def play_samples(samples: np.ndarray, sample_rate: int) -> None:
    sd.play(samples, samplerate=sample_rate)
    sd.wait()


def record_samples(seconds: float, sample_rate: int) -> np.ndarray:
    frame_count = int(seconds * sample_rate)
    recording = sd.rec(frame_count, samplerate=sample_rate, channels=1, dtype="float32")
    sd.wait()
    return recording[:, 0].copy()
