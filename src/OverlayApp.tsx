import { useEffect, useRef, useState } from "react";
import { Capsule } from "./components/Capsule";
import { dismissPreviewOverlay, onOverlayLevels, onOverlayState, requestOverlayCancel, startOverlayDrag, type OverlayPayload } from "./lib/bridge";

const initial: OverlayPayload = {
  visible: false,
  state: "idle",
  profileName: "Dictation",
  cleanupEnabled: false,
};

const stateLabel: Record<OverlayPayload["state"], string> = {
  idle: "Ready",
  recording: "Listening",
  processing: "Writing",
  success: "Pasted",
  error: "Couldn't finish",
};

export default function OverlayApp() {
  const [payload, setPayload] = useState(initial);
  const [levels, setLevels] = useState<number[] | undefined>(undefined);
  // Only a real dictation listens to the microphone; previews animate on their own.
  const listening = payload.state === "recording" && !payload.preview;
  const listeningRef = useRef(listening);

  useEffect(() => {
    document.documentElement.classList.add("overlay-document");
    let disposed = false;
    let stops: Array<() => void> = [];
    void Promise.all([
      onOverlayState(setPayload),
      onOverlayLevels((next) => { if (listeningRef.current) setLevels(next); }),
    ]).then((listeners) => {
      if (disposed) listeners.forEach((stop) => stop());
      else stops = listeners;
    });
    return () => { disposed = true; stops.forEach((stop) => stop()); document.documentElement.classList.remove("overlay-document"); };
  }, []);

  // A new take starts from the pill's own breathing until fresh levels arrive.
  useEffect(() => {
    listeningRef.current = listening;
    if (!listening) setLevels(undefined);
  }, [listening]);

  const draggable = payload.draggable === true;

  return (
    <div className="overlay-stage">
      <Capsule
        state={payload.state}
        color={payload.color}
        levels={listening ? levels : undefined}
        draggable={draggable}
        title={`${payload.profileName}: ${stateLabel[payload.state]}${draggable ? ". Drag to move." : ""}`}
        onCancel={() => void (payload.preview ? dismissPreviewOverlay() : requestOverlayCancel())}
        onMouseDown={draggable
          ? (event) => {
            if (event.button === 0 && !(event.target as HTMLElement).closest("button")) {
              void startOverlayDrag();
            }
          }
          : undefined}
      />
    </div>
  );
}
