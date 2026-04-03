import base64
import json
import struct
import zlib
from dataclasses import dataclass
from pathlib import Path

MAGIC = b"RSN1"


@dataclass
class TransferPayload:
    payload_type: str
    text: str | None = None
    file_name: str | None = None
    file_bytes: bytes | None = None


def build_text_payload(text: str) -> bytes:
    message = {
        "type": "text",
        "text": text,
    }
    return json.dumps(message, separators=(",", ":")).encode("utf-8")


def build_file_payload(file_path: Path) -> bytes:
    content = file_path.read_bytes()
    message = {
        "type": "file",
        "name": file_path.name,
        "data": base64.b64encode(content).decode("ascii"),
    }
    return json.dumps(message, separators=(",", ":")).encode("utf-8")


def pack_frame(payload: bytes) -> bytes:
    crc = zlib.crc32(payload) & 0xFFFFFFFF
    header = MAGIC + struct.pack(">II", len(payload), crc)
    return header + payload


def unpack_frame(frame: bytes) -> TransferPayload:
    if len(frame) < 12:
        raise ValueError("Frame too short")

    magic = frame[:4]
    if magic != MAGIC:
        raise ValueError("Invalid frame magic")

    length, expected_crc = struct.unpack(">II", frame[4:12])
    payload = frame[12:12 + length]
    if len(payload) != length:
        raise ValueError("Incomplete payload")

    actual_crc = zlib.crc32(payload) & 0xFFFFFFFF
    if actual_crc != expected_crc:
        raise ValueError("CRC mismatch")

    parsed = json.loads(payload.decode("utf-8"))
    msg_type = parsed.get("type")
    if msg_type == "text":
        return TransferPayload(payload_type="text", text=parsed.get("text", ""))

    if msg_type == "file":
        name = parsed.get("name")
        encoded = parsed.get("data", "")
        data = base64.b64decode(encoded.encode("ascii"))
        return TransferPayload(payload_type="file", file_name=name, file_bytes=data)

    raise ValueError(f"Unsupported payload type: {msg_type}")
