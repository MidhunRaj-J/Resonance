"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  DEFAULT_CONFIG,
  buildFilePayload,
  buildTextPayload,
  decodeAudioBlob,
  decodeWavFile,
  encodeFrameToAudio,
  formatBytes,
  packFrame,
  samplesToWavBlob,
  type TransferPayload,
} from "@/lib/resonance";

import styles from "./page.module.css";

type Mode = "text" | "file";
type ReceiveMode = "upload" | "listen";
type OutputState =
  | { kind: "idle" }
  | { kind: "text"; value: string; bytes: number }
  | { kind: "file"; value: string; url: string; bytes: number };

function statusCopy(payload: TransferPayload | null): string {
  if (!payload) {
    return "Upload a WAV file to decode it back into text or a small file.";
  }

  if (payload.payloadType === "text") {
    return "Decoded a text payload successfully.";
  }

  return `Decoded a file payload: ${payload.fileName ?? "received.bin"}.`;
}

function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, "-");
}

export default function Home() {
  const [mode, setMode] = useState<Mode>("text");
  const [text, setText] = useState("No-network AirDrop demo");
  const [file, setFile] = useState<File | null>(null);
  const [sampleRate, setSampleRate] = useState(String(DEFAULT_CONFIG.sampleRate));
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [generatedName, setGeneratedName] = useState("resonance.wav");
  const [generationStatus, setGenerationStatus] = useState("Ready to generate a WAV in the browser.");
  const [decodeFile, setDecodeFile] = useState<File | null>(null);
  const [receiveMode, setReceiveMode] = useState<ReceiveMode>("upload");
  const [listenSeconds, setListenSeconds] = useState("10");
  const [listening, setListening] = useState(false);
  const [decodedPayload, setDecodedPayload] = useState<TransferPayload | null>(null);
  const [output, setOutput] = useState<OutputState>({ kind: "idle" });
  const [decodeStatus, setDecodeStatus] = useState("Choose a WAV recording to decode.");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const listenTimeoutRef = useRef<number | null>(null);
  const recordedChunksRef = useRef<BlobPart[]>([]);

  const selectedSampleRate = Number(sampleRate) || DEFAULT_CONFIG.sampleRate;
  const estimatedTextBytes = useMemo(() => new TextEncoder().encode(text).length, [text]);

  useEffect(() => {
    return () => {
      if (generatedUrl) {
        URL.revokeObjectURL(generatedUrl);
      }
    };
  }, [generatedUrl]);

  useEffect(() => {
    return () => {
      if (output.kind === "file") {
        URL.revokeObjectURL(output.url);
      }
    };
  }, [output]);

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      clearListenTimeout();
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      }
      stopMediaTracks();
    };
  }, []);

  function clearListenTimeout(): void {
    if (listenTimeoutRef.current !== null) {
      window.clearTimeout(listenTimeoutRef.current);
      listenTimeoutRef.current = null;
    }
  }

  function stopMediaTracks(): void {
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
  }

  function applyDecodedPayload(payload: TransferPayload): void {
    setDecodedPayload(payload);
    setDecodeStatus(statusCopy(payload));

    if (output.kind === "file") {
      URL.revokeObjectURL(output.url);
    }

    if (payload.payloadType === "text") {
      const textBytes = new TextEncoder().encode(payload.text ?? "");
      setOutput({
        kind: "text",
        value: payload.text ?? "",
        bytes: textBytes.length,
      });
      return;
    }

    const bytes = payload.fileBytes ?? new Uint8Array();
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const blob = new Blob([arrayBuffer], {
      type: "application/octet-stream",
    });
    setOutput({
      kind: "file",
      value: payload.fileName ?? "received.bin",
      url: URL.createObjectURL(blob),
      bytes: bytes.length,
    });
  }

  async function createWaveFromMode(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const config = { ...DEFAULT_CONFIG, sampleRate: selectedSampleRate };
      let payloadBytes: Uint8Array;
      let label: string;

      if (mode === "text") {
        payloadBytes = buildTextPayload(text.trim().length > 0 ? text : " ");
        label = "resonance-text.wav";
      } else {
        if (!file) {
          throw new Error("Choose a file before generating a WAV.");
        }
        payloadBytes = await buildFilePayload(file);
        label = `${safeFileName(file.name.replace(/\.[^.]+$/, "")) || "resonance"}-encoded.wav`;
      }

      const frame = packFrame(payloadBytes);
      const samples = encodeFrameToAudio(frame, config);
      const blob = samplesToWavBlob(samples, config.sampleRate);
      const url = URL.createObjectURL(blob);

      if (generatedUrl) {
        URL.revokeObjectURL(generatedUrl);
      }

      setGeneratedUrl(url);
      setGeneratedName(label);
      setGenerationStatus(
        `Created ${label} from ${mode === "text" ? formatBytes(payloadBytes.length) : file ? formatBytes(file.size) : "0 B"} of payload.`,
      );
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "Unable to generate the WAV.");
      setGenerationStatus("Generation failed.");
    } finally {
      setBusy(false);
    }
  }

  function playGenerated(): void {
    if (!generatedUrl) {
      return;
    }

    const audio = new Audio(generatedUrl);
    void audio.play();
  }

  function downloadGenerated(): void {
    if (!generatedUrl) {
      return;
    }

    const link = document.createElement("a");
    link.href = generatedUrl;
    link.download = generatedName;
    link.click();
  }

  async function decodeSelectedWave(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      if (!decodeFile) {
        throw new Error("Choose a WAV file to decode.");
      }

      const payload = await decodeWavFile(decodeFile, { ...DEFAULT_CONFIG, sampleRate: selectedSampleRate });
      applyDecodedPayload(payload);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "Unable to decode the WAV.");
      setDecodeStatus("Decoding failed.");
      setDecodedPayload(null);
      setOutput({ kind: "idle" });
    } finally {
      setBusy(false);
    }
  }

  function stopListeningAndDecode(): void {
    clearListenTimeout();
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    }
  }

  async function startListening(): Promise<void> {
    setError(null);

    if (!("MediaRecorder" in window) || !("mediaDevices" in navigator) || !navigator.mediaDevices?.getUserMedia) {
      setError("Microphone recording is not supported in this browser.");
      return;
    }

    if (listening) {
      return;
    }

    setBusy(true);
    setListening(true);
    setDecodeStatus("Listening through your microphone...");
    recordedChunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          noiseSuppression: false,
          echoCancellation: false,
          autoGainControl: false,
        },
      });

      mediaStreamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          recordedChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        try {
          const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || "audio/webm" });
          const payload = await decodeAudioBlob(blob, { ...DEFAULT_CONFIG, sampleRate: selectedSampleRate });
          applyDecodedPayload(payload);
        } catch (caughtError) {
          setError(caughtError instanceof Error ? caughtError.message : "Unable to decode microphone recording.");
          setDecodeStatus("Listening decode failed.");
          setDecodedPayload(null);
          setOutput({ kind: "idle" });
        } finally {
          stopMediaTracks();
          mediaRecorderRef.current = null;
          setListening(false);
          setBusy(false);
        }
      };

      recorder.start(250);
      const seconds = Math.max(2, Math.min(25, Number(listenSeconds) || 10));
      listenTimeoutRef.current = window.setTimeout(() => {
        stopListeningAndDecode();
      }, seconds * 1000);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "Unable to access microphone.");
      setDecodeStatus("Could not start listening.");
      stopMediaTracks();
      mediaRecorderRef.current = null;
      setListening(false);
      setBusy(false);
    }
  }

  function speakDecodedText(): void {
    if (output.kind !== "text" || typeof window === "undefined" || !("speechSynthesis" in window)) {
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(output.value || "Empty message");
    utterance.rate = 1;
    utterance.pitch = 1;
    window.speechSynthesis.speak(utterance);
  }

  function stopSpeaking(): void {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  const textStats = [
    { label: "Payload", value: `${estimatedTextBytes} bytes` },
    { label: "Sample rate", value: `${selectedSampleRate.toLocaleString()} Hz` },
    { label: "Target", value: mode === "text" ? "text message" : file?.name ?? "file transfer" },
  ];

  return (
    <div className={styles.page}>
      <div className={styles.backdrop} aria-hidden="true">
        <span className={`${styles.orb} ${styles.orbOne}`} />
        <span className={`${styles.orb} ${styles.orbTwo}`} />
        <span className={`${styles.orb} ${styles.orbThree}`} />
      </div>

      <main className={styles.shell}>
        <section className={styles.hero}>
          <div>
            <div className={styles.brandRow}>
              <img className={styles.brandLogo} src="/logo.svg" alt="Resonance logo" />
              <p className={styles.brandName}>Resonance</p>
            </div>
            <h1 className={styles.heroTitle}>
              <span>Turn sound into a transfer interface.</span>
            </h1>
            <p className={styles.heroCopy}>
              Resonance now has a browser-first front end: craft a text or file payload, convert it into a WAV, play it,
              download it, or decode a recorded WAV back into readable output without leaving the page.
            </p>
            <div className={styles.heroActions}>
              <span className={styles.pill}>
                <span className={styles.pillDot} />
                Offline-friendly acoustic transfer
              </span>
              <span className={styles.pill}>WAV export and playback</span>
              <span className={styles.pill}>Decode uploaded recordings</span>
            </div>
          </div>

          <div className={styles.summaryCard}>
            <div className={styles.summaryMetric}>
              <span className={styles.summaryValue}>Browser</span>
              <span className={styles.summaryLabel}>No Python runtime required for the UI</span>
            </div>
            <div className={styles.summaryMetric}>
              <span className={styles.summaryValue}>Polished</span>
              <span className={styles.summaryLabel}>Layered gradients, cards, and motion</span>
            </div>
            <div className={styles.summaryMetric}>
              <span className={styles.summaryValue}>WAV</span>
              <span className={styles.summaryLabel}>Generate transferable audio files</span>
            </div>
            <div className={styles.summaryMetric}>
              <span className={styles.summaryValue}>Decode</span>
              <span className={styles.summaryLabel}>Read back text or file payloads</span>
            </div>
          </div>
        </section>

        <section className={styles.grid}>
          <article className={styles.card}>
            <header className={styles.cardHeader}>
              <div>
                <h2 className={styles.cardTitle}>Send</h2>
                <p className={styles.cardDescription}>
                  Build a payload, synthesize tones, and export a polished WAV ready for playback or sharing.
                </p>
              </div>
              <div className={styles.segmented} aria-label="Send mode selector">
                <button
                  className={`${styles.segment} ${mode === "text" ? styles.segmentActive : ""}`}
                  onClick={() => setMode("text")}
                  type="button"
                >
                  Text
                </button>
                <button
                  className={`${styles.segment} ${mode === "file" ? styles.segmentActive : ""}`}
                  onClick={() => setMode("file")}
                  type="button"
                >
                  File
                </button>
              </div>
            </header>

            <div className={styles.cardBody}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Sample rate</span>
                <select className={styles.select} value={sampleRate} onChange={(event) => setSampleRate(event.target.value)}>
                  <option value="22050">22,050 Hz</option>
                  <option value="44100">44,100 Hz</option>
                  <option value="48000">48,000 Hz</option>
                </select>
              </label>

              {mode === "text" ? (
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>Text payload</span>
                  <textarea
                    className={styles.textarea}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    placeholder="Type something short and acoustic-friendly..."
                  />
                </label>
              ) : (
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>File payload</span>
                  <input
                    className={styles.fileInput}
                    type="file"
                    onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                  />
                  <span className={styles.helperRow}>
                    <span>{file ? file.name : "Choose a small file to encode"}</span>
                    <span>{file ? formatBytes(file.size) : "Tip: tiny files decode most reliably"}</span>
                  </span>
                </label>
              )}

              <div className={styles.previewGrid}>
                {textStats.map((metric) => (
                  <div className={styles.previewCard} key={metric.label}>
                    <span className={styles.previewLabel}>{metric.label}</span>
                    <span className={styles.previewValue}>{metric.value}</span>
                  </div>
                ))}
              </div>

              <div className={styles.buttonRow}>
                <button className={`${styles.button} ${styles.primaryButton}`} disabled={busy} onClick={createWaveFromMode} type="button">
                  Generate WAV
                </button>
                <button className={`${styles.button} ${styles.secondaryButton}`} disabled={busy || !generatedUrl} onClick={playGenerated} type="button">
                  Play
                </button>
                <button className={`${styles.button} ${styles.ghostButton}`} disabled={!generatedUrl} onClick={downloadGenerated} type="button">
                  Download
                </button>
              </div>
            </div>

            <div className={styles.cardFooter}>
              <div className={`${styles.notice} ${generationStatus.includes("failed") ? styles.noticeError : styles.noticeSuccess}`}>
                {generationStatus}
              </div>
            </div>
          </article>

          <article className={styles.card}>
            <header className={styles.cardHeader}>
              <div>
                <h2 className={styles.cardTitle}>Listen</h2>
                <p className={styles.cardDescription}>
                  Let the site hear your microphone or upload WAV recordings and decode payloads directly in-browser.
                </p>
              </div>
              <div className={styles.segmented} aria-label="Listen mode selector">
                <button
                  className={`${styles.segment} ${receiveMode === "upload" ? styles.segmentActive : ""}`}
                  onClick={() => setReceiveMode("upload")}
                  type="button"
                >
                  Upload WAV
                </button>
                <button
                  className={`${styles.segment} ${receiveMode === "listen" ? styles.segmentActive : ""}`}
                  onClick={() => setReceiveMode("listen")}
                  type="button"
                >
                  Live Listen
                </button>
              </div>
            </header>

            <div className={styles.cardBody}>
              {receiveMode === "upload" ? (
                <>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>Recorded WAV</span>
                    <input
                      className={styles.fileInput}
                      type="file"
                      accept="audio/wav,.wav"
                      onChange={(event) => setDecodeFile(event.target.files?.[0] ?? null)}
                    />
                    <span className={styles.helperRow}>
                      <span>{decodeFile ? decodeFile.name : "Pick a recording exported or captured elsewhere"}</span>
                      <span>{decodeFile ? formatBytes(decodeFile.size) : "WAV from any sample rate is accepted"}</span>
                    </span>
                  </label>

                  <div className={styles.buttonRow}>
                    <button className={`${styles.button} ${styles.primaryButton}`} disabled={busy} onClick={decodeSelectedWave} type="button">
                      Decode WAV
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>Listen duration (seconds)</span>
                    <input
                      className={styles.input}
                      type="number"
                      min={2}
                      max={25}
                      value={listenSeconds}
                      onChange={(event) => setListenSeconds(event.target.value)}
                    />
                  </label>

                  <div className={styles.buttonRow}>
                    <button className={`${styles.button} ${styles.primaryButton}`} disabled={busy || listening} onClick={startListening} type="button">
                      Start Listening
                    </button>
                    <button
                      className={`${styles.button} ${styles.secondaryButton}`}
                      disabled={!listening}
                      onClick={stopListeningAndDecode}
                      type="button"
                    >
                      Stop and Decode
                    </button>
                  </div>

                  <div className={`${styles.notice} ${listening ? styles.noticeSuccess : ""}`}>
                    {listening
                      ? "Listening now. Hold your speaker close to this microphone, then stop to decode."
                      : "Press Start Listening to capture audio from your microphone and decode it in-browser."}
                  </div>
                </>
              )}

              <div className={styles.notice}>{decodeStatus}</div>
              {error ? <div className={`${styles.notice} ${styles.noticeError}`}>{error}</div> : null}

              <div className={styles.outputBox}>
                <h3 className={styles.outputTitle}>Decoded output</h3>
                {output.kind === "idle" ? (
                  <p className={styles.outputText}>No decoded payload yet.</p>
                ) : output.kind === "text" ? (
                  <>
                    <p className={styles.outputText}>{output.value || "(empty text payload)"}</p>
                    <div className={styles.helperRow}>
                      <span>{formatBytes(output.bytes)}</span>
                      <span>Text payload</span>
                    </div>
                    <div className={styles.buttonRow}>
                      <button className={`${styles.button} ${styles.secondaryButton}`} onClick={speakDecodedText} type="button">
                        Speak Message
                      </button>
                      <button className={`${styles.button} ${styles.ghostButton}`} onClick={stopSpeaking} type="button">
                        Stop Voice
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className={styles.outputText}>{output.value}</p>
                    <div className={styles.helperRow}>
                      <span>{formatBytes(output.bytes)}</span>
                      <span>File payload</span>
                    </div>
                    <a className={styles.downloadLink} href={output.url} download={output.value}>
                      Download recovered file
                    </a>
                  </>
                )}
              </div>

              <div className={styles.notice}>{statusCopy(decodedPayload)}</div>
            </div>
          </article>
        </section>

        <section className={styles.footerPanel}>
          <div className={styles.footerGrid}>
            <div className={styles.footerItem}>
              <h3 className={styles.footerTitle}>1. Encode</h3>
              <p className={styles.footerCopy}>Type a message or select a file and generate a WAV directly in the browser.</p>
            </div>
            <div className={styles.footerItem}>
              <h3 className={styles.footerTitle}>2. Share</h3>
              <p className={styles.footerCopy}>Play the tones over speakers or download the WAV for use in the existing CLI flow.</p>
            </div>
            <div className={styles.footerItem}>
              <h3 className={styles.footerTitle}>3. Recover</h3>
              <p className={styles.footerCopy}>Use live microphone listening or upload a recording to decode text and file payloads.</p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
