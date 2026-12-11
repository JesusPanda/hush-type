import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

interface Recording {
  bytes: Uint8Array;
  mimeType: string;
  durationMs: number;
}

export interface StopOptions {
  trimSilence: boolean;
  thresholdDb: number;
  /** Re-encode as 16 kHz mono WAV even when silence trimming is off. */
  forceWav?: boolean;
}

export interface RecorderMeterSnapshot {
  levels: number[];
  inputLevelDb: number;
}

export interface RecorderMeterStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => RecorderMeterSnapshot;
}

const DEFAULT_LEVELS = Array<number>(18).fill(0.14);
const IDLE_SNAPSHOT: RecorderMeterSnapshot = { levels: DEFAULT_LEVELS, inputLevelDb: -60 };
const METER_INTERVAL_MS = 40; // ~25 fps for crisp visual feedback without burning CPU

const writeText = (view: DataView, offset: number, text: string) => {
  for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
};

const writePcm16 = (samples: Float32Array, view: DataView, byteOffset: number) => {
  const count = samples.length;
  for (let index = 0; index < count; index += 1) {
    const sample = samples[index];
    const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
    view.setInt16(byteOffset + index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
};

const encodeWav = (samples: Float32Array, sampleRate: number) => {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);
  writeText(view, 0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeText(view, 8, "WAVE");
  writeText(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(view, 36, "data");
  view.setUint32(40, dataLength, true);
  writePcm16(samples, view, 44);
  return new Uint8Array(buffer);
};

const resample = (samples: Float32Array, sourceRate: number, targetRate = 16000) => {
  if (sourceRate === targetRate) return samples;
  const ratio = sourceRate / targetRate;
  const outputLength = Math.max(1, Math.floor(samples.length / ratio));
  const output = new Float32Array(outputLength);
  const lastIndex = samples.length - 1;
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio;
    const left = position | 0;
    const right = left < lastIndex ? left + 1 : lastIndex;
    const fraction = position - left;
    output[index] = samples[left] + (samples[right] - samples[left]) * fraction;
  }
  return output;
};

async function decodeWithContext(arrayBuffer: ArrayBuffer, offline: boolean) {
  const context = offline ? new OfflineAudioContext(1, 1, 16000) : new AudioContext();
  try {
    const audio = await context.decodeAudioData(arrayBuffer);
    if (audio.numberOfChannels === 1) {
      return { mono: audio.getChannelData(0), sampleRate: audio.sampleRate };
    }
    const mono = new Float32Array(audio.length);
    const invChannels = 1 / audio.numberOfChannels;
    for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
      const data = audio.getChannelData(channel);
      for (let index = 0; index < data.length; index += 1) mono[index] += data[index] * invChannels;
    }
    return { mono, sampleRate: audio.sampleRate };
  } finally {
    if ("close" in context && typeof context.close === "function") {
      await context.close();
    }
  }
}

async function decodeMono(blob: Blob) {
  const arrayBuffer = await blob.arrayBuffer();
  if (typeof OfflineAudioContext !== "undefined") {
    try {
      // OfflineAudioContext avoids opening an OS audio output device just to decode recorded audio.
      // Pass a slice so a failed decode never detaches the buffer needed for the AudioContext fallback.
      return await decodeWithContext(arrayBuffer.slice(0), true);
    } catch {
      // Fall back to standard AudioContext if the WebView rejects OfflineAudioContext decoding.
    }
  }
  return decodeWithContext(arrayBuffer, false);
}

const toWavRecording = (samples: Float32Array, sampleRate: number): Recording => {
  const downsampled = resample(samples, sampleRate, 16000);
  return {
    bytes: encodeWav(downsampled, 16000),
    mimeType: "audio/wav",
    durationMs: Math.round((downsampled.length / 16000) * 1000),
  };
};

async function convertToWav(blob: Blob): Promise<Recording> {
  const { mono, sampleRate } = await decodeMono(blob);
  return toWavRecording(mono, sampleRate);
}

async function trimToSpeech(blob: Blob, thresholdDb: number): Promise<Recording | null> {
  const { mono, sampleRate } = await decodeMono(blob);
  const frameSize = Math.max(1, Math.round(sampleRate * 0.02));
  const thresholdSq = (10 ** (thresholdDb / 20)) ** 2;
  const frameCount = Math.ceil(mono.length / frameSize);
  const active = new Uint8Array(frameCount);
  let firstActive = -1;
  let lastActive = -1;
  for (let frame = 0; frame < frameCount; frame += 1) {
    const offset = frame * frameSize;
    const end = Math.min(mono.length, offset + frameSize);
    let energy = 0;
    for (let index = offset; index < end; index += 1) {
      const sample = mono[index];
      energy += sample * sample;
    }
    if (energy / Math.max(1, end - offset) >= thresholdSq) {
      active[frame] = 1;
      if (firstActive < 0) firstActive = frame;
      lastActive = frame;
    }
  }
  if (firstActive < 0) return null;

  const paddingFrames = Math.ceil(0.12 / 0.02);
  const minGapFrames = Math.ceil(0.65 / 0.02);
  const firstFrame = Math.max(0, firstActive - paddingFrames);
  const lastFrame = Math.min(frameCount, lastActive + paddingFrames + 1);
  const ranges: Array<[number, number]> = [];
  let rangeStart = firstFrame;
  let frame = firstFrame;
  while (frame < lastFrame) {
    if (active[frame]) {
      frame += 1;
      continue;
    }
    const silenceStart = frame;
    while (frame < lastFrame && !active[frame]) frame += 1;
    if (frame - silenceStart >= minGapFrames) {
      ranges.push([rangeStart, Math.min(lastFrame, silenceStart + paddingFrames)]);
      rangeStart = Math.max(firstFrame, frame - paddingFrames);
    }
  }
  ranges.push([rangeStart, lastFrame]);

  let totalSamples = 0;
  const sampleRanges: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const s = start * frameSize;
    const e = Math.min(mono.length, end * frameSize);
    if (e > s) {
      sampleRanges.push([s, e]);
      totalSamples += e - s;
    }
  }
  const compact = new Float32Array(totalSamples);
  let writeOffset = 0;
  for (const [start, end] of sampleRanges) {
    compact.set(mono.subarray(start, end), writeOffset);
    writeOffset += end - start;
  }
  return toWavRecording(compact, sampleRate);
}

export interface StartOptions {
  /**
   * Streams the microphone as 16 kHz, 16-bit, mono little-endian PCM in ~100 ms chunks, for
   * live transcription. stop() then resolves with the same audio as a 16 kHz WAV.
   */
  onPcm?: (chunk: Uint8Array) => void;
  /**
   * Receives compact 7-bar symmetric voice levels (~20 Hz) while recording, including when the
   * main window is hidden in the tray, so the floating overlay reacts directly to your voice.
   */
  onOverlayLevels?: (levels: number[]) => void;
}

const LIVE_RATE = 16000;
/** 100 ms of audio at 16 kHz, the chunk size Gemini Live recommends. */
const LIVE_CHUNK_SAMPLES = 1600;

const toPcm16 = (samples: Float32Array) => {
  const bytes = new Uint8Array(samples.length * 2);
  writePcm16(samples, new DataView(bytes.buffer), 0);
  return bytes;
};

/** Linear-interpolation resampler that keeps its phase across chunks with zero boxed arrays. */
class StreamResampler {
  private tail = new Float32Array(0);
  private position = 0;
  constructor(private readonly ratio: number) {}

  push(input: Float32Array): Float32Array {
    if (this.ratio === 1) return input.slice();
    const totalLength = this.tail.length + input.length;
    const buffer = new Float32Array(totalLength);
    buffer.set(this.tail);
    buffer.set(input, this.tail.length);

    let outCount = 0;
    let probe = this.position;
    while (probe + 1 < totalLength) {
      outCount += 1;
      probe += this.ratio;
    }
    if (outCount === 0) {
      this.tail = buffer;
      return new Float32Array(0);
    }
    const output = new Float32Array(outCount);
    let position = this.position;
    for (let index = 0; index < outCount; index += 1) {
      const left = position | 0;
      const fraction = position - left;
      output[index] = buffer[left] + (buffer[left + 1] - buffer[left]) * fraction;
      position += this.ratio;
    }
    const keep = Math.min(totalLength, position | 0);
    this.tail = buffer.slice(keep);
    this.position = position - keep;
    return output;
  }
}

interface PcmStream {
  processor: ScriptProcessorNode;
  sink: GainNode;
  resampler: StreamResampler;
  pending: Float32Array[];
  pendingLength: number;
  all: Float32Array[];
  allLength: number;
  onPcm: (chunk: Uint8Array) => void;
}

const joinSamples = (parts: Float32Array[], length: number) => {
  if (parts.length === 1 && parts[0].length === length) return parts[0];
  const joined = new Float32Array(length);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
};

/** Sends whole 100 ms chunks in a single pass, or flushes remaining samples when stopping. */
const drainPcm = (stream: PcmStream, flush: boolean) => {
  if (stream.pendingLength === 0) return;
  if (!flush && stream.pendingLength < LIVE_CHUNK_SAMPLES) return;
  const joined = joinSamples(stream.pending, stream.pendingLength);
  let offset = 0;
  while (joined.length - offset >= LIVE_CHUNK_SAMPLES) {
    stream.onPcm(toPcm16(joined.subarray(offset, offset + LIVE_CHUNK_SAMPLES)));
    offset += LIVE_CHUNK_SAMPLES;
  }
  if (flush && offset < joined.length) {
    stream.onPcm(toPcm16(joined.subarray(offset)));
    offset = joined.length;
  }
  if (offset < joined.length) {
    const rest = joined.slice(offset);
    stream.pending = [rest];
    stream.pendingLength = rest.length;
  } else {
    stream.pending = [];
    stream.pendingLength = 0;
  }
};

/** Subscribes only the calling component to live microphone bars & dB without re-rendering App. */
export function useRecorderMeter(meter: RecorderMeterStore): RecorderMeterSnapshot {
  return useSyncExternalStore(meter.subscribe, meter.getSnapshot, meter.getSnapshot);
}

export function useRecorder() {
  const [isRecording, setIsRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const meterTimerRef = useRef<number | null>(null);
  const pcmRef = useRef<PcmStream | null>(null);

  // External meter store keeps 25 fps level animations isolated from the root App tree.
  const meterSnapshotRef = useRef<RecorderMeterSnapshot>(IDLE_SNAPSHOT);
  const meterListenersRef = useRef<Set<() => void>>(new Set());

  const publishMeter = useCallback((next: RecorderMeterSnapshot) => {
    meterSnapshotRef.current = next;
    meterListenersRef.current.forEach((listener) => listener());
  }, []);

  const meterRef = useRef<RecorderMeterStore>({
    subscribe: (listener) => {
      meterListenersRef.current.add(listener);
      return () => {
        meterListenersRef.current.delete(listener);
      };
    },
    getSnapshot: () => meterSnapshotRef.current,
  });

  const stopPcm = useCallback(() => {
    const stream = pcmRef.current;
    pcmRef.current = null;
    if (!stream) return;
    stream.processor.onaudioprocess = null;
    stream.processor.disconnect();
    stream.sink.disconnect();
  }, []);

  const stopTracks = useCallback(() => {
    stopPcm();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (meterTimerRef.current !== null) window.clearInterval(meterTimerRef.current);
    meterTimerRef.current = null;
    if (audioContextRef.current) void audioContextRef.current.close();
    audioContextRef.current = null;
    publishMeter(IDLE_SNAPSHOT);
  }, [publishMeter, stopPcm]);

  useEffect(() => stopTracks, [stopTracks]);

  const animateLevels = useCallback((analyser: AnalyserNode, onOverlayLevels?: (levels: number[]) => void) => {
    const data = new Uint8Array(analyser.frequencyBinCount);
    const samples = new Float32Array(analyser.fftSize);
    let smoothedDb = -60;
    const smoothedOverlay = [0.16, 0.16, 0.16, 0.16, 0.16, 0.16, 0.16];
    let lastOverlaySentQuiet = false;
    // Symmetric center-weighted envelope so the floating pill reacts evenly from the middle out.
    const SYMMETRY_WEIGHT = [0.46, 0.68, 0.88, 1.0, 0.88, 0.68, 0.46];

    // Use setInterval rather than requestAnimationFrame so overlay voice levels keep flowing
    // even when the main window is hidden in the system tray (where Chromium pauses RAF).
    meterTimerRef.current = window.setInterval(() => {
      const wantMain = !document.hidden && meterListenersRef.current.size > 0;
      const wantOverlay = Boolean(onOverlayLevels);
      if (!wantMain && !wantOverlay) return;

      analyser.getByteFrequencyData(data);
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const s = samples[i];
        energy += s * s;
      }
      const rms = Math.sqrt(energy / samples.length);
      const measuredDb = Math.max(-60, Math.min(0, 20 * Math.log10(Math.max(rms, 0.001))));
      const smoothing = measuredDb > smoothedDb ? 0.45 : 0.16;
      smoothedDb += (measuredDb - smoothedDb) * smoothing;

      if (wantMain) {
        const levels = new Array<number>(18);
        const binSpan = data.length * 0.55;
        for (let index = 0; index < 18; index += 1) {
          const bucket = Math.floor((index / 18) * binSpan);
          levels[index] = Math.max(0.12, (data[bucket] ?? 0) / 255);
        }
        publishMeter({ levels, inputLevelDb: smoothedDb });
      }

      if (wantOverlay && onOverlayLevels) {
        // Normalize voice loudness (-52 dB quiet floor to -14 dB strong speech) blended with 4 speech frequency bands.
        const voiceEnergy = Math.max(0, Math.min(1, (smoothedDb + 52) / 38));
        const bandSpan = Math.max(8, Math.floor(data.length * 0.35));
        const band = (i: number) => {
          const start = Math.floor((i / 4) * bandSpan);
          const end = Math.max(start + 1, Math.floor(((i + 1) / 4) * bandSpan));
          let sum = 0;
          for (let b = start; b < end; b += 1) sum += data[b] ?? 0;
          return sum / ((end - start) * 255);
        };
        const bands = [band(0), band(1), band(2), band(3)];
        // Mirror bands around center (3 -> 2 -> 1 -> 0 -> 1 -> 2 -> 3) for crisp symmetric motion.
        const bandIndex = [3, 2, 1, 0, 1, 2, 3];
        let maxDelta = 0;
        let isQuiet = true;
        for (let i = 0; i < 7; i += 1) {
          const raw = Math.min(1, voiceEnergy * 0.65 + bands[bandIndex[i]] * 0.65);
          const target = Math.max(0.16, Math.min(1, 0.16 + raw * 0.84 * SYMMETRY_WEIGHT[i]));
          const rate = target > smoothedOverlay[i] ? 0.55 : 0.25;
          const next = smoothedOverlay[i] + (target - smoothedOverlay[i]) * rate;
          maxDelta = Math.max(maxDelta, Math.abs(next - smoothedOverlay[i]));
          smoothedOverlay[i] = Math.round(next * 1000) / 1000;
          if (smoothedOverlay[i] > 0.185) isQuiet = false;
        }
        if (!isQuiet || !lastOverlaySentQuiet || maxDelta > 0.008) {
          lastOverlaySentQuiet = isQuiet;
          onOverlayLevels(smoothedOverlay.slice());
        }
      }
    }, METER_INTERVAL_MS);
  }, [publishMeter]);

  const start = useCallback(async (options: StartOptions = {}) => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    streamRef.current = stream;
    try {
      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      chunksRef.current = [];
      if (options.onPcm) {
        // Live mode streams PCM instead of recording a compressed file. ScriptProcessorNode is
        // deprecated but works in every Tauri webview without loading a worklet module.
        const processor = audioContext.createScriptProcessor(2048, 1, 1);
        const sink = audioContext.createGain();
        sink.gain.value = 0;
        const pcm: PcmStream = {
          processor,
          sink,
          resampler: new StreamResampler(audioContext.sampleRate / LIVE_RATE),
          pending: [],
          pendingLength: 0,
          all: [],
          allLength: 0,
          onPcm: options.onPcm,
        };
        processor.onaudioprocess = (event) => {
          if (pcmRef.current !== pcm) return;
          const resampled = pcm.resampler.push(event.inputBuffer.getChannelData(0));
          if (!resampled.length) return;
          pcm.pending.push(resampled);
          pcm.pendingLength += resampled.length;
          pcm.all.push(resampled);
          pcm.allLength += resampled.length;
          drainPcm(pcm, false);
        };
        source.connect(processor);
        processor.connect(sink);
        sink.connect(audioContext.destination);
        pcmRef.current = pcm;
        recorderRef.current = null;
      } else {
        const preferred = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) =>
          MediaRecorder.isTypeSupported(type),
        );
        const recorder = new MediaRecorder(stream, preferred ? { mimeType: preferred } : undefined);
        recorder.ondataavailable = (event) => {
          if (event.data.size) chunksRef.current.push(event.data);
        };
        recorder.start(200);
        recorderRef.current = recorder;
      }
      startedAtRef.current = Date.now();
      setIsRecording(true);
      animateLevels(analyser, options.onOverlayLevels);
    } catch (cause) {
      stopTracks();
      throw cause;
    }
  }, [animateLevels, stopTracks]);

  const stop = useCallback(
    (options: StopOptions) =>
      new Promise<Recording>((resolve, reject) => {
        const pcm = pcmRef.current;
        if (pcm) {
          // Send what is left, then hand back the whole take as WAV for history, retries, and fallback.
          drainPcm(pcm, true);
          const samples = joinSamples(pcm.all, pcm.allLength);
          setIsRecording(false);
          stopTracks();
          resolve({
            bytes: encodeWav(samples, LIVE_RATE),
            mimeType: "audio/wav",
            durationMs: Math.round((samples.length / LIVE_RATE) * 1000),
          });
          return;
        }
        const recorder = recorderRef.current;
        if (!recorder || recorder.state === "inactive") {
          reject(new Error("No recording is active."));
          return;
        }
        recorder.onerror = () => {
          recorderRef.current = null;
          setIsRecording(false);
          stopTracks();
          reject(new Error("The microphone recording failed."));
        };
        recorder.onstop = async () => {
          try {
            const blob = new Blob(chunksRef.current, { type: recorder.mimeType });
            const originalDurationMs = Date.now() - startedAtRef.current;
            recorderRef.current = null;
            setIsRecording(false);
            stopTracks();
            if (options.trimSilence) {
              try {
                const trimmed = await trimToSpeech(blob, options.thresholdDb);
                if (!trimmed) {
                  reject(new Error("No speech was detected, so nothing was sent."));
                  return;
                }
                resolve(trimmed);
                return;
              } catch (cause) {
                if (cause instanceof Error && cause.message.includes("No speech")) {
                  reject(cause);
                  return;
                }
                // If this WebView cannot decode its MediaRecorder format, safely fall back to the original audio.
              }
            } else if (options.forceWav) {
              try {
                resolve(await convertToWav(blob));
                return;
              } catch {
                // Fall back to the original audio; the provider will report whether it accepts it.
              }
            }
            resolve({
              bytes: new Uint8Array(await blob.arrayBuffer()),
              mimeType: recorder.mimeType || blob.type,
              durationMs: originalDurationMs,
            });
          } catch (cause) {
            reject(cause instanceof Error ? cause : new Error(String(cause)));
          }
        };
        recorder.stop();
      }),
    [stopTracks],
  );

  const cancel = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
    }
    recorderRef.current = null;
    chunksRef.current = [];
    stopPcm();
    setIsRecording(false);
    stopTracks();
  }, [stopPcm, stopTracks]);

  return { isRecording, meter: meterRef.current, start, stop, cancel };
}
