const MAGIC = new Uint8Array([82, 83, 78, 49]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface ModemConfig {
  sampleRate: number;
  amplitude: number;
  toneSeconds: number;
  gapSeconds: number;
  syncFrequency: number;
  startFrequency: number;
  endFrequency: number;
  symbolBaseFrequency: number;
  symbolStepFrequency: number;
  symbols: number;
  syncRepetitions: number;
  detectToleranceHz: number;
}

export interface TransferPayload {
  payloadType: "text" | "file";
  text?: string;
  fileName?: string;
  fileBytes?: Uint8Array;
}

export const DEFAULT_CONFIG: ModemConfig = {
  sampleRate: 44_100,
  amplitude: 0.72,
  toneSeconds: 0.045,
  gapSeconds: 0.012,
  syncFrequency: 13_200,
  startFrequency: 13_680,
  endFrequency: 14_160,
  symbolBaseFrequency: 14_500,
  symbolStepFrequency: 120,
  symbols: 16,
  syncRepetitions: 6,
  detectToleranceHz: 70,
};

function mergeConfig(config?: Partial<ModemConfig>): ModemConfig {
  return { ...DEFAULT_CONFIG, ...config };
}

function byteToNibbles(data: Uint8Array): number[] {
  const nibbles: number[] = [];
  for (const byte of data) {
    nibbles.push((byte >> 4) & 0x0f, byte & 0x0f);
  }
  return nibbles;
}

function nibblesToBytes(nibbles: number[]): Uint8Array {
  if (nibbles.length % 2 !== 0) {
    throw new Error("Odd number of nibbles");
  }

  const bytes = new Uint8Array(nibbles.length / 2);
  for (let index = 0; index < nibbles.length; index += 2) {
    bytes[index / 2] = ((nibbles[index] & 0x0f) << 4) | (nibbles[index + 1] & 0x0f);
  }
  return bytes;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }

  return (crc ^ 0xffffffff) >>> 0;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }

  return globalThis.btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = globalThis.atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function sanitizeFileName(name: string): string {
  const cleaned = name.split(/[\\/]/).pop() ?? "received.bin";
  return cleaned.replace(/[<>:"|?*\x00-\x1f]/g, "_").trim() || "received.bin";
}

function applyFade(samples: Float32Array, sampleRate: number, fadeSeconds = 0.004): Float32Array {
  const fadeLen = Math.max(1, Math.floor(sampleRate * fadeSeconds));
  if (fadeLen * 2 >= samples.length) {
    return samples;
  }

  const output = samples.slice();
  for (let index = 0; index < fadeLen; index += 1) {
    const factor = index / fadeLen;
    output[index] *= factor;
    output[output.length - 1 - index] *= factor;
  }

  return output;
}

function sineTone(frequency: number, duration: number, sampleRate: number, amplitude: number): Float32Array {
  const count = Math.max(1, Math.floor(duration * sampleRate));
  const waveform = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    waveform[index] = amplitude * Math.sin((2 * Math.PI * frequency * index) / sampleRate);
  }
  return applyFade(waveform, sampleRate);
}

function silence(duration: number, sampleRate: number): Float32Array {
  return new Float32Array(Math.max(1, Math.floor(duration * sampleRate)));
}

function concatFloat32Arrays(chunks: Float32Array[]): Float32Array {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function symbolFrequency(symbol: number, config: ModemConfig): number {
  if (symbol < 0 || symbol >= config.symbols) {
    throw new Error(`Invalid symbol: ${symbol}`);
  }
  return config.symbolBaseFrequency + symbol * config.symbolStepFrequency;
}

function dominantPower(samples: Float32Array, sampleRate: number, frequency: number): number {
  const coefficient = (2 * Math.PI * frequency) / sampleRate;
  const cosine = Math.cos(coefficient);
  const factor = 2 * cosine;

  let q0 = 0;
  let q1 = 0;
  let q2 = 0;

  for (const sample of samples) {
    q0 = sample + factor * q1 - q2;
    q2 = q1;
    q1 = q0;
  }

  return q1 * q1 + q2 * q2 - factor * q1 * q2;
}

function percentile(values: number[], quantile: number): number {
  if (values.length === 0) {
    return 0;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * quantile)));
  return sorted[rank];
}

function segmentTones(samples: Float32Array, sampleRate: number): Float32Array[] {
  const absolute = Array.from(samples, (value) => Math.abs(value));
  const threshold = Math.max(0.02, percentile(absolute, 0.9) * 0.45);
  const mask = absolute.map((value) => value > threshold);
  const minGap = Math.floor(sampleRate * 0.006);
  const minLength = Math.floor(sampleRate * 0.016);
  const segments: Float32Array[] = [];

  let index = 0;
  while (index < samples.length) {
    if (!mask[index]) {
      index += 1;
      continue;
    }

    const start = index;
    let gapRun = 0;

    while (index < samples.length) {
      if (mask[index]) {
        gapRun = 0;
      } else {
        gapRun += 1;
        if (gapRun >= minGap) {
          break;
        }
      }
      index += 1;
    }

    const end = Math.min(samples.length, Math.max(start, index - gapRun + 1));
    if (end - start >= minLength) {
      segments.push(samples.slice(start, end));
    }

    index += 1;
  }

  return segments;
}

function classifySegment(segment: Float32Array, config: ModemConfig): { kind: "start" | "end" | "sync" | "symbol" | "unknown"; symbol?: number } {
  const candidates: Array<{ kind: "start" | "end" | "sync" | "symbol"; symbol?: number; frequency: number }> = [
    { kind: "start", frequency: config.startFrequency },
    { kind: "end", frequency: config.endFrequency },
    { kind: "sync", frequency: config.syncFrequency },
  ];

  for (let symbol = 0; symbol < config.symbols; symbol += 1) {
    candidates.push({ kind: "symbol", symbol, frequency: symbolFrequency(symbol, config) });
  }

  let best = candidates[0];
  let bestPower = dominantPower(segment, config.sampleRate, best.frequency);
  let secondPower = Number.NEGATIVE_INFINITY;

  for (let index = 1; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const power = dominantPower(segment, config.sampleRate, candidate.frequency);
    if (power > bestPower) {
      secondPower = bestPower;
      best = candidate;
      bestPower = power;
    } else if (power > secondPower) {
      secondPower = power;
    }
  }

  if (!Number.isFinite(bestPower) || bestPower <= 0 || (Number.isFinite(secondPower) && secondPower > 0 && bestPower / secondPower < 1.12)) {
    return { kind: "unknown" };
  }

  if (best.kind === "symbol" && best.symbol !== undefined) {
    return { kind: "symbol", symbol: best.symbol };
  }

  return { kind: best.kind };
}

export function buildTextPayload(text: string): Uint8Array {
  return encoder.encode(JSON.stringify({ type: "text", text }));
}

export async function buildFilePayload(file: File): Promise<Uint8Array> {
  const raw = new Uint8Array(await file.arrayBuffer());
  return encoder.encode(
    JSON.stringify({
      type: "file",
      name: file.name,
      data: bytesToBase64(raw),
    }),
  );
}

export function packFrame(payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(12 + payload.length);
  frame.set(MAGIC, 0);
  const view = new DataView(frame.buffer);
  view.setUint32(4, payload.length, false);
  view.setUint32(8, crc32(payload), false);
  frame.set(payload, 12);
  return frame;
}

export function unpackFrame(frame: Uint8Array): TransferPayload {
  if (frame.length < 12) {
    throw new Error("Frame too short");
  }

  for (let index = 0; index < MAGIC.length; index += 1) {
    if (frame[index] !== MAGIC[index]) {
      throw new Error("Invalid frame magic");
    }
  }

  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const length = view.getUint32(4, false);
  const expectedCrc = view.getUint32(8, false);
  const payload = frame.slice(12, 12 + length);

  if (payload.length !== length) {
    throw new Error("Incomplete payload");
  }

  const actualCrc = crc32(payload);
  if (actualCrc !== expectedCrc) {
    throw new Error("CRC mismatch");
  }

  const parsed = JSON.parse(decoder.decode(payload)) as { type?: string; text?: string; name?: string; data?: string };

  if (parsed.type === "text") {
    return {
      payloadType: "text",
      text: typeof parsed.text === "string" ? parsed.text : "",
    };
  }

  if (parsed.type === "file") {
    const fileName = typeof parsed.name === "string" ? sanitizeFileName(parsed.name) : "received.bin";
    const data = typeof parsed.data === "string" ? base64ToBytes(parsed.data) : new Uint8Array();
    return {
      payloadType: "file",
      fileName,
      fileBytes: data,
    };
  }

  throw new Error(`Unsupported payload type: ${parsed.type ?? "unknown"}`);
}

export function encodeFrameToAudio(frame: Uint8Array, config?: Partial<ModemConfig>): Float32Array {
  const cfg = mergeConfig(config);
  const chunks: Float32Array[] = [silence(0.25, cfg.sampleRate)];

  for (let repetition = 0; repetition < cfg.syncRepetitions; repetition += 1) {
    chunks.push(sineTone(cfg.syncFrequency, cfg.toneSeconds, cfg.sampleRate, cfg.amplitude));
    chunks.push(silence(cfg.gapSeconds, cfg.sampleRate));
  }

  chunks.push(sineTone(cfg.startFrequency, cfg.toneSeconds, cfg.sampleRate, cfg.amplitude));
  chunks.push(silence(cfg.gapSeconds, cfg.sampleRate));

  for (const symbol of byteToNibbles(frame)) {
    chunks.push(sineTone(symbolFrequency(symbol, cfg), cfg.toneSeconds, cfg.sampleRate, cfg.amplitude));
    chunks.push(silence(cfg.gapSeconds, cfg.sampleRate));
  }

  chunks.push(sineTone(cfg.endFrequency, cfg.toneSeconds, cfg.sampleRate, cfg.amplitude));
  chunks.push(silence(0.15, cfg.sampleRate));

  return concatFloat32Arrays(chunks);
}

export function samplesToWavBlob(samples: Float32Array, sampleRate: number): Blob {
  const clipped = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    clipped[index] = Math.round(Math.max(-1, Math.min(1, samples[index])) * 32_767);
  }

  const buffer = new ArrayBuffer(44 + clipped.byteLength);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + clipped.byteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, clipped.byteLength, true);
  new Uint8Array(buffer, 44).set(new Uint8Array(clipped.buffer));

  return new Blob([buffer], { type: "audio/wav" });
}

function resampleLinear(samples: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (inputRate === outputRate || samples.length === 0) {
    return samples;
  }

  const ratio = outputRate / inputRate;
  const outputLength = Math.max(1, Math.floor(samples.length * ratio));
  const output = new Float32Array(outputLength);

  for (let index = 0; index < outputLength; index += 1) {
    const position = index / ratio;
    const left = Math.floor(position);
    const right = Math.min(samples.length - 1, left + 1);
    const t = position - left;
    output[index] = samples[left] * (1 - t) + samples[right] * t;
  }

  return output;
}

function downmixAudioBuffer(audioBuffer: AudioBuffer): Float32Array {
  const frameCount = audioBuffer.length;
  const channels = audioBuffer.numberOfChannels;
  const output = new Float32Array(frameCount);

  for (let channel = 0; channel < channels; channel += 1) {
    const channelData = audioBuffer.getChannelData(channel);
    for (let index = 0; index < frameCount; index += 1) {
      output[index] += channelData[index];
    }
  }

  if (channels > 1) {
    for (let index = 0; index < frameCount; index += 1) {
      output[index] /= channels;
    }
  }

  return output;
}

async function decodeAudioBlobToSamples(blob: Blob): Promise<{ sampleRate: number; samples: Float32Array }> {
  const AudioContextCtor = globalThis.AudioContext ?? (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!AudioContextCtor) {
    throw new Error("Audio decoding is not supported in this browser.");
  }

  const context = new AudioContextCtor();

  try {
    const buffer = await blob.arrayBuffer();
    const decoded = await context.decodeAudioData(buffer.slice(0));
    return {
      sampleRate: decoded.sampleRate,
      samples: downmixAudioBuffer(decoded),
    };
  } catch {
    throw new Error("Could not decode captured audio. Try a cleaner recording.");
  } finally {
    await context.close();
  }
}

export async function decodeWavFile(file: File, config?: Partial<ModemConfig>): Promise<TransferPayload> {
  const cfg = mergeConfig(config);
  const buffer = await file.arrayBuffer();
  const samples = parseWavBuffer(buffer);
  const normalized = samples.sampleRate === cfg.sampleRate ? samples.samples : resampleLinear(samples.samples, samples.sampleRate, cfg.sampleRate);
  const frame = decodeAudioToFrame(normalized, cfg);
  return unpackFrame(frame);
}

export async function decodeAudioBlob(blob: Blob, config?: Partial<ModemConfig>): Promise<TransferPayload> {
  const cfg = mergeConfig(config);
  const decoded = await decodeAudioBlobToSamples(blob);
  const normalized = decoded.sampleRate === cfg.sampleRate
    ? decoded.samples
    : resampleLinear(decoded.samples, decoded.sampleRate, cfg.sampleRate);
  const frame = decodeAudioToFrame(normalized, cfg);
  return unpackFrame(frame);
}

export function decodeAudioToFrame(samples: Float32Array, config?: Partial<ModemConfig>): Uint8Array {
  const cfg = mergeConfig(config);
  const segments = segmentTones(samples, cfg.sampleRate);
  const nibbles: number[] = [];
  let inPayload = false;

  for (const segment of segments) {
    const classification = classifySegment(segment, cfg);

    if (classification.kind === "start") {
      inPayload = true;
      nibbles.length = 0;
      continue;
    }

    if (classification.kind === "end" && inPayload) {
      break;
    }

    if (!inPayload || classification.kind !== "symbol" || classification.symbol === undefined) {
      continue;
    }

    nibbles.push(classification.symbol);
  }

  if (nibbles.length === 0) {
    throw new Error("No payload symbols detected");
  }

  return nibblesToBytes(nibbles);
}

function parseWavBuffer(buffer: ArrayBuffer): { sampleRate: number; samples: Float32Array } {
  const view = new DataView(buffer);
  const readAscii = (offset: number, length: number): string => {
    let output = "";
    for (let index = 0; index < length; index += 1) {
      output += String.fromCharCode(view.getUint8(offset + index));
    }
    return output;
  };

  if (readAscii(0, 4) !== "RIFF" || readAscii(8, 4) !== "WAVE") {
    throw new Error("Only PCM WAV files are supported");
  }

  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataLength = 0;

  while (offset + 8 <= buffer.byteLength) {
    const chunkId = readAscii(offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkDataOffset = offset + 8;

    if (chunkId === "fmt ") {
      const audioFormat = view.getUint16(chunkDataOffset, true);
      channels = view.getUint16(chunkDataOffset + 2, true);
      sampleRate = view.getUint32(chunkDataOffset + 4, true);
      bitsPerSample = view.getUint16(chunkDataOffset + 14, true);

      if (audioFormat !== 1 || bitsPerSample !== 16) {
        throw new Error("Only 16-bit PCM WAV files are supported");
      }
    } else if (chunkId === "data") {
      dataOffset = chunkDataOffset;
      dataLength = chunkSize;
      break;
    }

    offset = chunkDataOffset + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || sampleRate <= 0 || channels <= 0) {
    throw new Error("Invalid WAV file");
  }

  const frameCount = Math.floor(dataLength / 2 / channels);
  const output = new Float32Array(frameCount);

  for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      const sampleOffset = dataOffset + (frameIndex * channels + channel) * 2;
      sum += view.getInt16(sampleOffset, true) / 32_768;
    }
    output[frameIndex] = sum / channels;
  }

  return { sampleRate, samples: output };
}

export function formatBytes(byteCount: number): string {
  if (byteCount < 1024) {
    return `${byteCount} B`;
  }

  const units = ["KB", "MB", "GB"];
  let value = byteCount / 1024;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}
