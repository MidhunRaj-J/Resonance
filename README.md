# Resonance

Resonance is an acoustic transfer app that sends text or small files through speaker-to-microphone audio tones.

It does not require Wi-Fi, Bluetooth, or cables. One device emits encoded tones, and another records and decodes them.

## How It Works

1. Payload is wrapped with metadata and CRC integrity check.
2. Bytes are split into 4-bit symbols.
3. Each symbol maps to one frequency bin (MFSK-style).
4. Receiver records audio, segments tone bursts, runs FFT, and maps frequencies back to symbols.
5. Symbols are converted back to bytes and validated.

## Install

```bash
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
pip install -e .
```

## Usage

Send text and save generated WAV:

```bash
resonance send-text --text "Hello from Resonance" --wav hello.wav
```

Send text and play over speakers:

```bash
resonance send-text --text "Hello phone" --wav hello.wav --play
```

Send a small file:

```bash
resonance send-file --file notes.txt --wav notes.wav --play
```

Decode from an existing WAV file:

```bash
resonance receive --from-wav hello.wav
```

Decode from microphone (live capture):

```bash
resonance receive --listen-seconds 15
```

## Web UI

The repository now includes a polished Next.js front end in `web/` for browser-based sending and decoding.

```bash
cd web
npm install
npm run dev
```

Open the local development URL printed by Next.js, then use the Send and Receive panels to generate WAV files or decode uploaded recordings.

Web UI capabilities now include:

- Send mode: type text or choose a file, generate a transfer WAV, play it, and download it.
- Listen mode: decode from uploaded WAV files or let the website listen through your microphone and decode in-browser.
- Text playback: after decoding text, use Speak Message to read it aloud using browser speech synthesis.

## Interview Demo Flow

1. On laptop, run:

```bash
resonance send-text --text "No-network AirDrop demo" --play
```

2. On phone or second device, record with any voice recorder.
3. Move recorded file to your laptop and decode:

```bash
resonance receive --from-wav recorded.wav
```

## Practical Notes

- Best for small payloads (short text and tiny files).
- Keep speaker and microphone close, with medium volume.
- Works best in low-noise rooms.
- You can lower frequencies in `src/resonance/modem.py` if your device heavily filters very high frequencies.

## Quality and CI

Run backend tests locally:

```bash
pip install -e .[dev]
pytest -q
```

Run frontend production build locally:

```bash
cd web
npm install
npm run build
```

GitHub Actions is configured in `.github/workflows/ci.yml` to run both backend tests and frontend build checks on pull requests.
