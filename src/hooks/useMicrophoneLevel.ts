import { useEffect, useState } from "react";
import { onMainVisibility } from "../lib/bridge";

export type MicrophoneMonitorState = "idle" | "starting" | "active" | "unavailable";

const MIN_LEVEL_DB = -60;

export function useMicrophoneLevel(enabled: boolean) {
  const [levelDb, setLevelDb] = useState(MIN_LEVEL_DB);
  const [state, setState] = useState<MicrophoneMonitorState>("idle");
  const [docVisible, setDocVisible] = useState(() => !document.hidden);
  const [nativeVisible, setNativeVisible] = useState(true);

  useEffect(() => {
    const onVisibility = () => setDocVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    let disposed = false;
    let unlisten: () => void = () => undefined;
    void onMainVisibility((visible) => {
      if (!disposed) setNativeVisible(visible);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      unlisten();
    };
  }, []);

  // Release the microphone immediately whenever the window is hidden/minimized to tray.
  const active = enabled && docVisible && nativeVisible;

  useEffect(() => {
    if (!active) {
      setLevelDb(MIN_LEVEL_DB);
      setState("idle");
      return;
    }

    let disposed = false;
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let animation: number | null = null;
    let smoothedDb = MIN_LEVEL_DB;
    let lastPublishedAt = 0;
    setState("starting");

    void navigator.mediaDevices
      .getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      .then((nextStream) => {
        if (disposed) {
          nextStream.getTracks().forEach((track) => track.stop());
          return;
        }

        stream = nextStream;
        try {
          context = new AudioContext();
          const source = context.createMediaStreamSource(nextStream);
          const analyser = context.createAnalyser();
          analyser.fftSize = 1024;
          source.connect(analyser);
          const samples = new Float32Array(analyser.fftSize);
          setState("active");

          const tick = (now: number) => {
            animation = requestAnimationFrame(tick);
            if (now - lastPublishedAt < 50) return;
            lastPublishedAt = now;
            analyser.getFloatTimeDomainData(samples);
            let energy = 0;
            for (let i = 0; i < samples.length; i += 1) {
              const sample = samples[i];
              energy += sample * sample;
            }
            const rms = Math.sqrt(energy / samples.length);
            const measuredDb = Math.max(MIN_LEVEL_DB, Math.min(0, 20 * Math.log10(Math.max(rms, 0.001))));
            const smoothing = measuredDb > smoothedDb ? 0.45 : 0.14;
            smoothedDb += (measuredDb - smoothedDb) * smoothing;
            setLevelDb(smoothedDb);
          };
          animation = requestAnimationFrame(tick);
        } catch {
          nextStream.getTracks().forEach((track) => track.stop());
          stream = null;
          if (context) {
            void context.close();
            context = null;
          }
          if (!disposed) {
            setLevelDb(MIN_LEVEL_DB);
            setState("unavailable");
          }
        }
      })
      .catch(() => {
        if (!disposed) {
          setLevelDb(MIN_LEVEL_DB);
          setState("unavailable");
        }
      });

    return () => {
      disposed = true;
      if (animation !== null) cancelAnimationFrame(animation);
      stream?.getTracks().forEach((track) => track.stop());
      if (context) void context.close();
    };
  }, [active]);

  return { levelDb, state };
}
