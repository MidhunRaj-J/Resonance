from dataclasses import dataclass

import numpy as np

from .audio import silence, sine_tone


@dataclass(frozen=True)
class ModemConfig:
    sample_rate: int = 44100
    amplitude: float = 0.72
    tone_seconds: float = 0.045
    gap_seconds: float = 0.012
    sync_frequency: float = 13200.0
    start_frequency: float = 13680.0
    end_frequency: float = 14160.0
    symbol_base_frequency: float = 14500.0
    symbol_step_frequency: float = 120.0
    symbols: int = 16
    sync_repetitions: int = 6
    detect_tolerance_hz: float = 70.0


def _byte_to_nibbles(data: bytes) -> list[int]:
    nibbles: list[int] = []
    for byte in data:
        nibbles.append((byte >> 4) & 0x0F)
        nibbles.append(byte & 0x0F)
    return nibbles


def _nibbles_to_bytes(nibbles: list[int]) -> bytes:
    if len(nibbles) % 2 != 0:
        raise ValueError("Odd number of nibbles")

    out = bytearray()
    for i in range(0, len(nibbles), 2):
        high = nibbles[i] & 0x0F
        low = nibbles[i + 1] & 0x0F
        out.append((high << 4) | low)
    return bytes(out)


def symbol_frequency(symbol: int, config: ModemConfig) -> float:
    if symbol < 0 or symbol >= config.symbols:
        raise ValueError(f"Invalid symbol: {symbol}")
    return config.symbol_base_frequency + symbol * config.symbol_step_frequency


def encode_frame_to_audio(frame: bytes, config: ModemConfig | None = None) -> np.ndarray:
    cfg = config or ModemConfig()
    chunks: list[np.ndarray] = [silence(0.25, cfg.sample_rate)]

    for _ in range(cfg.sync_repetitions):
        chunks.append(sine_tone(cfg.sync_frequency, cfg.tone_seconds, cfg.sample_rate, cfg.amplitude))
        chunks.append(silence(cfg.gap_seconds, cfg.sample_rate))

    chunks.append(sine_tone(cfg.start_frequency, cfg.tone_seconds, cfg.sample_rate, cfg.amplitude))
    chunks.append(silence(cfg.gap_seconds, cfg.sample_rate))

    for symbol in _byte_to_nibbles(frame):
        chunks.append(sine_tone(symbol_frequency(symbol, cfg), cfg.tone_seconds, cfg.sample_rate, cfg.amplitude))
        chunks.append(silence(cfg.gap_seconds, cfg.sample_rate))

    chunks.append(sine_tone(cfg.end_frequency, cfg.tone_seconds, cfg.sample_rate, cfg.amplitude))
    chunks.append(silence(0.15, cfg.sample_rate))

    return np.concatenate(chunks)


def _dominant_frequency(samples: np.ndarray, sample_rate: int) -> float:
    if len(samples) == 0:
        return 0.0

    window = np.hanning(len(samples)).astype(np.float32)
    spectrum = np.fft.rfft(samples * window)
    magnitudes = np.abs(spectrum)
    peak_index = int(np.argmax(magnitudes))
    return float(peak_index * sample_rate / len(samples))


def _segment_tones(samples: np.ndarray, sample_rate: int) -> list[np.ndarray]:
    if len(samples) == 0:
        return []

    absolute = np.abs(samples)
    threshold = max(0.02, float(np.percentile(absolute, 90) * 0.45))
    mask = absolute > threshold

    min_gap = int(sample_rate * 0.006)
    min_len = int(sample_rate * 0.016)

    segments: list[np.ndarray] = []
    i = 0
    n = len(samples)
    while i < n:
        if not mask[i]:
            i += 1
            continue

        start = i
        gap_run = 0
        while i < n:
            if mask[i]:
                gap_run = 0
            else:
                gap_run += 1
                if gap_run >= min_gap:
                    break
            i += 1

        end = max(start, i - gap_run + 1)
        if end - start >= min_len:
            segments.append(samples[start:end])

    return segments


def _classify_frequency(freq: float, config: ModemConfig) -> tuple[str, int | None]:
    cfg = config
    if abs(freq - cfg.start_frequency) <= cfg.detect_tolerance_hz:
        return "start", None
    if abs(freq - cfg.end_frequency) <= cfg.detect_tolerance_hz:
        return "end", None
    if abs(freq - cfg.sync_frequency) <= cfg.detect_tolerance_hz:
        return "sync", None

    nearest_symbol = None
    nearest_distance = float("inf")
    for symbol in range(cfg.symbols):
        sf = symbol_frequency(symbol, cfg)
        d = abs(freq - sf)
        if d < nearest_distance:
            nearest_distance = d
            nearest_symbol = symbol

    if nearest_symbol is not None and nearest_distance <= cfg.detect_tolerance_hz:
        return "symbol", nearest_symbol

    return "unknown", None


def decode_audio_to_frame(samples: np.ndarray, config: ModemConfig | None = None) -> bytes:
    cfg = config or ModemConfig()
    segments = _segment_tones(samples, cfg.sample_rate)

    in_payload = False
    symbols: list[int] = []

    for segment in segments:
        freq = _dominant_frequency(segment, cfg.sample_rate)
        kind, symbol = _classify_frequency(freq, cfg)

        if kind == "start":
            in_payload = True
            symbols.clear()
            continue

        if kind == "end" and in_payload:
            break

        if not in_payload:
            continue

        if kind == "symbol" and symbol is not None:
            symbols.append(symbol)

    if not symbols:
        raise ValueError("No payload symbols detected")

    return _nibbles_to_bytes(symbols)
