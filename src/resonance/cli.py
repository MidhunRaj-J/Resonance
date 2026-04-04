import argparse
import sys
from pathlib import Path

from .audio import play_samples, read_wav, record_samples, write_wav
from .modem import ModemConfig, decode_audio_to_frame, encode_frame_to_audio
from .protocol import (
    TransferPayload,
    build_file_payload,
    build_text_payload,
    pack_frame,
    unpack_frame,
)


def _require_positive(name: str, value: float) -> None:
    if value <= 0:
        raise ValueError(f"{name} must be greater than zero")


def _decode_payload_from_samples(samples, config: ModemConfig) -> TransferPayload:
    frame = decode_audio_to_frame(samples, config)
    return unpack_frame(frame)


def _print_received(payload: TransferPayload, save_dir: Path) -> None:
    if payload.payload_type == "text":
        print("Received text:")
        print(payload.text or "")
        return

    if payload.payload_type == "file":
        if payload.file_name is None or payload.file_bytes is None:
            raise ValueError("Invalid file payload")
        save_dir.mkdir(parents=True, exist_ok=True)
        output = save_dir / Path(payload.file_name).name
        output.write_bytes(payload.file_bytes)
        print(f"Received file saved to: {output} ({len(payload.file_bytes)} bytes)")
        return

    raise ValueError(f"Unsupported payload type: {payload.payload_type}")


def cmd_send_text(args: argparse.Namespace) -> int:
    _require_positive("sample-rate", args.sample_rate)
    cfg = ModemConfig(sample_rate=args.sample_rate)
    payload = build_text_payload(args.text)
    frame = pack_frame(payload)
    samples = encode_frame_to_audio(frame, cfg)

    output_wav = Path(args.wav).expanduser()
    write_wav(output_wav, samples, cfg.sample_rate)
    print(f"WAV written to {output_wav}")

    if args.play:
        print("Playing encoded audio...")
        play_samples(samples, cfg.sample_rate)

    return 0


def cmd_send_file(args: argparse.Namespace) -> int:
    _require_positive("sample-rate", args.sample_rate)
    cfg = ModemConfig(sample_rate=args.sample_rate)
    file_path = Path(args.file).expanduser()
    if not file_path.exists():
        raise FileNotFoundError(f"File not found: {file_path}")
    if not file_path.is_file():
        raise ValueError(f"Not a file: {file_path}")

    payload = build_file_payload(file_path)
    frame = pack_frame(payload)
    samples = encode_frame_to_audio(frame, cfg)

    output_wav = Path(args.wav).expanduser()
    write_wav(output_wav, samples, cfg.sample_rate)
    print(f"WAV written to {output_wav}")

    if args.play:
        print("Playing encoded audio...")
        play_samples(samples, cfg.sample_rate)

    return 0


def cmd_receive(args: argparse.Namespace) -> int:
    _require_positive("sample-rate", args.sample_rate)
    _require_positive("listen-seconds", args.listen_seconds)
    cfg = ModemConfig(sample_rate=args.sample_rate)
    save_dir = Path(args.save_dir).expanduser()

    if args.from_wav:
        samples, wav_rate = read_wav(Path(args.from_wav).expanduser())
        if wav_rate != cfg.sample_rate:
            raise ValueError(
                f"Sample rate mismatch: WAV is {wav_rate}, expected {cfg.sample_rate}. "
                "Use --sample-rate to match the WAV."
            )
    else:
        print(f"Listening for {args.listen_seconds:.1f} seconds...")
        samples = record_samples(args.listen_seconds, cfg.sample_rate)

    payload = _decode_payload_from_samples(samples, cfg)
    _print_received(payload, save_dir)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="resonance",
        description="Resonance acoustic transfer (text/small files over sound)",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )

    sub = parser.add_subparsers(dest="command", required=True)

    send_text = sub.add_parser("send-text", help="Encode and optionally play a text payload")
    send_text.add_argument("--text", required=True, help="Text to transfer")
    send_text.add_argument("--wav", default="resonance_out.wav", help="Output WAV file path")
    send_text.add_argument("--sample-rate", type=int, default=44100)
    send_text.add_argument("--play", action="store_true", help="Play the generated audio")
    send_text.set_defaults(func=cmd_send_text)

    send_file = sub.add_parser("send-file", help="Encode and optionally play a file payload")
    send_file.add_argument("--file", required=True, help="Path to file to transfer")
    send_file.add_argument("--wav", default="resonance_out.wav", help="Output WAV file path")
    send_file.add_argument("--sample-rate", type=int, default=44100)
    send_file.add_argument("--play", action="store_true", help="Play the generated audio")
    send_file.set_defaults(func=cmd_send_file)

    receive = sub.add_parser("receive", help="Decode payload from mic recording or WAV")
    receive.add_argument("--from-wav", help="Decode from WAV file instead of microphone")
    receive.add_argument("--listen-seconds", type=float, default=12.0)
    receive.add_argument("--sample-rate", type=int, default=44100)
    receive.add_argument("--save-dir", default="received", help="Directory for received files")
    receive.set_defaults(func=cmd_receive)

    return parser


def main() -> int:
    parser = build_parser()
    try:
        args = parser.parse_args()
        return args.func(args)
    except (FileNotFoundError, ValueError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
