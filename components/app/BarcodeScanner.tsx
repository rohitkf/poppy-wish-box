"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { Sheet } from "@/components/ui/sheet";
import { FIELD } from "@/components/ui/fields";
import { cleanBarcode, isBarcode } from "@/lib/barcode";
import { cn } from "@/lib/client/util";

type Detector = { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> };
type DetectorClass = {
  new (opts: { formats: string[] }): Detector;
  getSupportedFormats(): Promise<string[]>;
};

// Food packs: EAN-13 in the UK and Europe, EAN-8 on small packs, UPC-A on American imports.
const FORMATS = ["ean_13", "ean_8", "upc_a"];

let detector: Promise<Detector> | null = null;

/**
 * The phone's own barcode reader where there is one (Chrome on Android), else ZXing in
 * WebAssembly (iPhone Safari, Firefox, desktop), loaded from this app (scripts/copy-zxing.mjs).
 */
function getDetector(): Promise<Detector> {
  detector ??= (async () => {
    const Native = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
    if (Native) {
      try {
        const supported = await Native.getSupportedFormats();
        const formats = FORMATS.filter((f) => supported.includes(f));
        if (formats.includes("ean_13")) return new Native({ formats });
      } catch {
        /* fall through to ZXing */
      }
    }
    const { BarcodeDetector, prepareZXingModule, ZXING_WASM_VERSION } = await import("barcode-detector/ponyfill");
    await prepareZXingModule({
      overrides: {
        locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? `/zxing/${ZXING_WASM_VERSION}/${path}` : prefix + path),
      },
      fireImmediately: true,
    });
    return new BarcodeDetector({ formats: FORMATS as ("ean_13" | "ean_8" | "upc_a")[] });
  })();
  detector.catch(() => {
    detector = null;
  });
  return detector;
}

type CameraState = "starting" | "scanning" | "denied" | "none" | "failed";

const MESSAGES: Record<Exclude<CameraState, "scanning" | "starting">, string> = {
  denied: "Camera access is off for this app. Allow it in your browser's settings, or type the numbers below.",
  none: "There's no camera to use here. Type the numbers under the barcode instead.",
  failed: "The camera didn't start. Close this and try again, or type the numbers below.",
};

/** A camera view that reads a product barcode, with typing the numbers as a fallback. */
export function BarcodeScanner({
  open,
  onOpenChange,
  onCode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCode: (barcode: string) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Scan a barcode" description="Hold the barcode inside the frame. It reads by itself.">
      {open ? <ScannerBody onCode={onCode} /> : null}
    </Sheet>
  );
}

function ScannerBody({ onCode }: { onCode: (barcode: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<CameraState>("starting");
  const [torch, setTorch] = useState<{ on: boolean; set: (on: boolean) => Promise<void> } | null>(null);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState(false);
  const done = useRef(false);
  const onCodeRef = useRef(onCode);
  useEffect(() => {
    onCodeRef.current = onCode;
  });

  const finish = (code: string) => {
    if (done.current) return;
    done.current = true;
    navigator.vibrate?.(40);
    onCodeRef.current(code);
  };

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setState("none");
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
      } catch (e) {
        const name = (e as DOMException).name;
        return setState(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" || name === "OverconstrainedError" ? "none" : "failed");
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      const el = video.current;
      if (!el) return;
      el.srcObject = stream;
      try {
        await el.play();
      } catch {
        /* autoplay of a muted inline video is allowed; a rejection here is harmless */
      }

      // A torch, where the phone offers one (Android): handy at the back of a dark cupboard.
      const track = stream.getVideoTracks()[0];
      const caps = (track.getCapabilities?.() ?? {}) as { torch?: boolean };
      if (caps.torch) {
        const set = async (on: boolean) => {
          await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
          setTorch({ on, set });
        };
        setTorch({ on: false, set });
      }

      let reader: Detector;
      try {
        reader = await getDetector();
      } catch {
        return setState("failed");
      }
      setState("scanning");
      const tick = async () => {
        if (stopped || done.current) return;
        if (el.readyState >= 2) {
          try {
            for (const { rawValue } of await reader.detect(el)) {
              const code = cleanBarcode(rawValue);
              if (isBarcode(code)) return finish(code);
            }
          } catch {
            /* a frame that couldn't be read: try the next one */
          }
        }
        timer = setTimeout(tick, 120);
      };
      tick();
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const submitTyped = () => {
    const code = cleanBarcode(typed);
    if (isBarcode(code)) finish(code);
    else setTypedError(true);
  };

  const problem = state === "denied" || state === "none" || state === "failed" ? MESSAGES[state] : null;

  return (
    <div className="flex flex-col gap-4 pt-1">
      {problem ? (
        <div className="flex items-start gap-3 rounded-2xl border border-line-2 bg-sunken p-4 text-[14px] text-ink-2">
          <Icon.Camera size={20} className="mt-0.5 shrink-0 text-ink-3" />
          <p>{problem}</p>
        </div>
      ) : (
        <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-black">
          <video ref={video} muted playsInline autoPlay className="absolute inset-0 h-full w-full object-cover" />
          {/* The frame to aim with; reading isn't limited to it. */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden>
            <div className="relative h-[38%] w-[78%] rounded-xl shadow-[0_0_0_999px_rgba(0,0,0,0.35)] ring-2 ring-white/90">
              {state === "scanning" ? <div className="absolute inset-x-3 top-1/2 h-0.5 animate-pulse rounded-full bg-clay" /> : null}
            </div>
          </div>
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 p-3">
            <span className="rounded-full bg-black/55 px-3 py-1.5 text-[13px] font-medium text-white" role="status">
              {state === "starting" ? "Starting the camera…" : "Looking for a barcode…"}
            </span>
            {torch ? (
              <button
                type="button"
                onClick={() => torch.set(!torch.on).catch(() => setTorch(null))}
                aria-pressed={torch.on}
                aria-label={torch.on ? "Torch off" : "Torch on"}
                className={cn("flex h-10 w-10 items-center justify-center rounded-full", torch.on ? "bg-white text-black" : "bg-black/55 text-white")}
              >
                <Icon.Torch size={18} />
              </button>
            ) : null}
          </div>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitTyped();
        }}
        className="flex flex-col gap-1.5"
      >
        <label htmlFor="typed-barcode" className="text-[14px] font-semibold">
          Or type the numbers under the barcode
        </label>
        <div className="flex gap-2">
          <input
            id="typed-barcode"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={typed}
            onChange={(e) => {
              setTyped(cleanBarcode(e.target.value));
              setTypedError(false);
            }}
            placeholder="e.g. 5000157024671"
            enterKeyHint="search"
            aria-invalid={typedError}
            className={cn(FIELD, "flex-1 tabular-nums tracking-wide", typedError && "border-danger")}
          />
          <button type="submit" disabled={typed.length < 8} className="h-11 rounded-xl bg-ink px-4 text-[15px] font-semibold text-bg disabled:opacity-40">
            Look up
          </button>
        </div>
        {typedError ? <p className="text-[13px] text-danger">Those numbers don&apos;t make a valid barcode. Check them against the pack.</p> : null}
      </form>
    </div>
  );
}
