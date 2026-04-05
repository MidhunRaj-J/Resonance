from pathlib import Path

from resonance.protocol import (
    build_file_payload,
    build_text_payload,
    pack_frame,
    unpack_frame,
)


def test_text_payload_roundtrip() -> None:
    payload = build_text_payload("hello resonance")
    frame = pack_frame(payload)
    decoded = unpack_frame(frame)

    assert decoded.payload_type == "text"
    assert decoded.text == "hello resonance"


def test_file_payload_roundtrip(tmp_path: Path) -> None:
    source = tmp_path / "note.txt"
    source.write_bytes(b"small binary payload")

    payload = build_file_payload(source)
    frame = pack_frame(payload)
    decoded = unpack_frame(frame)

    assert decoded.payload_type == "file"
    assert decoded.file_name == "note.txt"
    assert decoded.file_bytes == b"small binary payload"


def test_crc_mismatch_raises() -> None:
    payload = build_text_payload("integrity")
    frame = bytearray(pack_frame(payload))
    frame[-1] ^= 0x01

    try:
        unpack_frame(bytes(frame))
        raised = False
    except ValueError as exc:
        raised = "CRC mismatch" in str(exc)

    assert raised
