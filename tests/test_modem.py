from resonance.modem import ModemConfig, decode_audio_to_frame, encode_frame_to_audio
from resonance.protocol import build_text_payload, pack_frame


def test_modem_frame_roundtrip() -> None:
    cfg = ModemConfig()
    frame = pack_frame(build_text_payload("modem parity"))

    audio = encode_frame_to_audio(frame, cfg)
    decoded = decode_audio_to_frame(audio, cfg)

    assert decoded == frame


def test_modem_rejects_silence() -> None:
    cfg = ModemConfig()
    audio = encode_frame_to_audio(b"", cfg)[:0]

    try:
        decode_audio_to_frame(audio, cfg)
        raised = False
    except ValueError as exc:
        raised = "No payload symbols detected" in str(exc)

    assert raised
