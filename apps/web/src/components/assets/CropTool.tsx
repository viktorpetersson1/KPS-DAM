"use client";

/**
 * CropTool — Bynder's "Crop / Extend canvas" (GAP 3), the client half of the
 * feature whose server half already exists:
 *   lib/assets/crop-actions.ts   → getCropSource(): original dimensions + a
 *                                  rendition to drag over
 *   POST /api/assets/{id}/crop   → renders and streams the result, writing one
 *                                  download_events row BEFORE any bytes exist
 *
 * Coordinate contract (the reason this component is not just a <canvas>): the
 * user drags over a DOWNSCALED rendition, but the API speaks ORIGINAL pixels.
 * Selection state is therefore kept as normalized 0..1 fractions and converted
 * to integer original-pixel values only at submit time — so resizing the
 * window, or the browser picking a different rendition, can never shift the
 * crop. The route re-validates the rectangle against the dimensions sharp
 * reports for the stored file, so a rounding disagreement is a clean 400, not
 * an out-of-bounds read.
 *
 * Images only: the route refuses non-image mimes, and getCropSource says so.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { getCropSource, type CropSource } from "@/lib/assets/crop-actions";

import styles from "./lightbox.module.css";

type Rect = { x: number; y: number; w: number; h: number };
type Background = "white" | "navy" | "transparent";
type Format = "jpg" | "png" | "webp";
type Handle = "nw" | "ne" | "sw" | "se" | "move";

const FORMATS: Format[] = ["jpg", "png", "webp"];
const BACKGROUNDS: Array<{ key: Background; label: string; cls: string }> = [
  { key: "white", label: "White", cls: styles.swWhite },
  { key: "navy", label: "Navy", cls: styles.swNavy },
  { key: "transparent", label: "Transparent", cls: styles.swTransparent },
];

/** Aspect presets Bynder offers; `null` = free-form. */
const RATIOS: Array<{ label: string; value: number | null }> = [
  { label: "Free", value: null },
  { label: "1:1", value: 1 },
  { label: "16:9", value: 16 / 9 },
  { label: "4:3", value: 4 / 3 },
  { label: "3:4", value: 3 / 4 },
];

const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Keep a normalized rect inside the image and never smaller than 1%. */
function normalize(rect: Rect): Rect {
  const x = clamp01(rect.x);
  const y = clamp01(rect.y);
  const w = Math.max(0.01, Math.min(1 - x, rect.w));
  const h = Math.max(0.01, Math.min(1 - y, rect.h));
  return { x, y, w, h };
}

export function CropTool({ assetId }: { assetId: string }) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<CropSource | null>(null);
  const [rect, setRect] = useState<Rect>(FULL);
  const [ratio, setRatio] = useState<number | null>(null);
  const [pad, setPad] = useState(0);
  const [bg, setBg] = useState<Background>("white");
  const [format, setFormat] = useState<Format>("jpg");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ handle: Handle; start: Rect; ox: number; oy: number } | null>(null);

  /* Load the source lazily — nothing is fetched until the tool is opened. */
  useEffect(() => {
    if (!open || source !== null) return;
    let alive = true;
    getCropSource(assetId)
      .then((s) => alive && setSource(s))
      .catch(() => alive && setSource({ ok: false, reason: "Could not load this asset." }));
    return () => {
      alive = false;
    };
  }, [open, assetId, source]);

  /* A new asset invalidates everything (the lightbox reuses this component). */
  useEffect(() => {
    setSource(null);
    setRect(FULL);
    setRatio(null);
    setPad(0);
    setError(null);
  }, [assetId]);

  /** Apply an aspect ratio around the selection's centre, staying in bounds. */
  const applyRatio = useCallback(
    (r: Rect, target: number | null, aspect: number): Rect => {
      if (target === null) return normalize(r);
      // Ratios are expressed in PIXELS, so convert through the image aspect.
      const wantW = r.h * (target / aspect);
      const next =
        wantW <= 1
          ? { ...r, w: wantW, x: r.x + (r.w - wantW) / 2 }
          : (() => {
              const h = (1 * aspect) / target;
              return { ...r, w: 1, x: 0, h, y: r.y + (r.h - h) / 2 };
            })();
      return normalize(next);
    },
    [],
  );

  const src = source?.ok === true ? source : null;
  const aspect = src ? src.width / src.height : 1;

  /* ---------------------------- drag handling ---------------------------- */

  function pointerFraction(event: { clientX: number; clientY: number }) {
    const box = frameRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return null;
    return {
      fx: clamp01((event.clientX - box.left) / box.width),
      fy: clamp01((event.clientY - box.top) / box.height),
    };
  }

  function beginDrag(handle: Handle, event: React.PointerEvent) {
    event.preventDefault();
    event.stopPropagation();
    const p = pointerFraction(event);
    if (!p) return;
    (event.target as Element).setPointerCapture?.(event.pointerId);
    dragRef.current = { handle, start: rect, ox: p.fx, oy: p.fy };
  }

  function onPointerMove(event: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const p = pointerFraction(event);
    if (!p) return;
    const dx = p.fx - drag.ox;
    const dy = p.fy - drag.oy;
    const s = drag.start;

    let next: Rect;
    if (drag.handle === "move") {
      next = {
        ...s,
        x: Math.min(Math.max(0, s.x + dx), 1 - s.w),
        y: Math.min(Math.max(0, s.y + dy), 1 - s.h),
      };
    } else {
      const west = drag.handle === "nw" || drag.handle === "sw";
      const north = drag.handle === "nw" || drag.handle === "ne";
      const x = west ? clamp01(s.x + dx) : s.x;
      const y = north ? clamp01(s.y + dy) : s.y;
      const w = west ? s.w - (x - s.x) : clamp01(s.x + s.w + dx) - s.x;
      const h = north ? s.h - (y - s.y) : clamp01(s.y + s.h + dy) - s.y;
      next = normalize({ x, y, w, h });
      if (ratio !== null) next = applyRatio(next, ratio, aspect);
    }
    setRect(normalize(next));
  }

  function endDrag(event: React.PointerEvent) {
    if (dragRef.current) {
      (event.target as Element).releasePointerCapture?.(event.pointerId);
      dragRef.current = null;
    }
  }

  /* ------------------------------ submit --------------------------------- */

  /** Normalized fractions → integer ORIGINAL pixels, clamped to the image. */
  function pixelRect(s: { width: number; height: number }) {
    const x = Math.min(Math.max(0, Math.round(rect.x * s.width)), s.width - 1);
    const y = Math.min(Math.max(0, Math.round(rect.y * s.height)), s.height - 1);
    const w = Math.max(1, Math.min(s.width - x, Math.round(rect.w * s.width)));
    const h = Math.max(1, Math.min(s.height - y, Math.round(rect.h * s.height)));
    return { x, y, w, h };
  }

  async function download() {
    if (!src) return;
    setBusy(true);
    setError(null);
    try {
      const box = pixelRect(src);
      const padding = Math.max(0, Math.round(pad));
      const response = await fetch(`/api/assets/${assetId}/crop`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          assetId,
          ...box,
          pad:
            padding > 0
              ? { top: padding, right: padding, bottom: padding, left: padding }
              : undefined,
          bg,
          format,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? `Could not render this crop (${response.status}).`);
        setBusy(false);
        return;
      }
      // Hand the bytes to the browser as a normal download, then release them.
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filenameFrom(response, src.filename, format);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setBusy(false);
      setOpen(false);
    } catch {
      setError("Could not reach the server — try again.");
      setBusy(false);
    }
  }

  /* ------------------------------ render --------------------------------- */

  const box = src ? pixelRect(src) : null;
  const padPx = Math.max(0, Math.round(pad));
  const pct = (v: number) => `${(v * 100).toFixed(4)}%`;

  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Crop / Extend canvas
      </Button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Crop / Extend canvas"
        className={styles.cropDialog}
      >
        {source === null ? (
          <p className={styles.toolLoading}>Loading the image…</p>
        ) : !source.ok ? (
          <p className={styles.toolError}>{source.reason}</p>
        ) : (
          <div className={styles.cropLayout}>
            <div className={styles.cropStage}>
              <div
                ref={frameRef}
                className={styles.cropFrame}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                <img className={styles.cropImage} src={source.previewUrl} alt="" draggable={false} />

                {padPx > 0 && box !== null && (
                  <div
                    className={styles.cropPadFrame}
                    style={{
                      left: pct(rect.x - padPx / source.width),
                      top: pct(rect.y - padPx / source.height),
                      width: pct(rect.w + (2 * padPx) / source.width),
                      height: pct(rect.h + (2 * padPx) / source.height),
                    }}
                  />
                )}

                <div
                  className={styles.cropSelection}
                  style={{
                    left: pct(rect.x),
                    top: pct(rect.y),
                    width: pct(rect.w),
                    height: pct(rect.h),
                  }}
                  onPointerDown={(event) => beginDrag("move", event)}
                >
                  {(["nw", "ne", "sw", "se"] as const).map((handle) => (
                    <button
                      key={handle}
                      type="button"
                      aria-label={`Resize ${handle.toUpperCase()}`}
                      className={`${styles.cropHandle} ${
                        styles[`handle${handle.toUpperCase()}` as keyof typeof styles]
                      }`}
                      onPointerDown={(event) => beginDrag(handle, event)}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className={styles.cropSide}>
              <p className={styles.microLabel}>Aspect ratio</p>
              <div className={styles.chipRow}>
                {RATIOS.map((r) => (
                  <button
                    key={r.label}
                    type="button"
                    className={`${styles.chip} ${ratio === r.value ? styles.chipOn : ""}`}
                    onClick={() => {
                      setRatio(r.value);
                      setRect((current) => applyRatio(current, r.value, aspect));
                    }}
                  >
                    {r.label}
                  </button>
                ))}
              </div>

              <p className={styles.microLabel}>Extend canvas</p>
              <div className={styles.chipRow}>
                {[0, 40, 80, 160].map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`${styles.chip} ${padPx === value ? styles.chipOn : ""}`}
                    onClick={() => setPad(value)}
                  >
                    {value === 0 ? "None" : `${value}px`}
                  </button>
                ))}
              </div>

              {padPx > 0 && (
                <>
                  <p className={styles.microLabel}>Fill</p>
                  <div className={styles.chipRow}>
                    {BACKGROUNDS.map((b) => (
                      <button
                        key={b.key}
                        type="button"
                        title={b.label}
                        aria-label={b.label}
                        aria-pressed={bg === b.key}
                        className={`${styles.swatch} ${b.cls} ${
                          bg === b.key ? styles.swatchOn : ""
                        }`}
                        onClick={() => setBg(b.key)}
                      />
                    ))}
                  </div>
                  {format === "jpg" && bg === "transparent" && (
                    <p className={styles.toolNote}>
                      JPEG has no transparency — the fill will be rendered white.
                    </p>
                  )}
                </>
              )}

              <p className={styles.microLabel}>Format</p>
              <div className={styles.chipRow}>
                {FORMATS.map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`${styles.chip} ${format === f ? styles.chipOn : ""}`}
                    onClick={() => setFormat(f)}
                  >
                    {f.toUpperCase()}
                  </button>
                ))}
              </div>

              {box !== null && (
                <div className={styles.readout}>
                  <span>Original</span>
                  <b>
                    {source.width} × {source.height}px
                  </b>
                  <span>Crop</span>
                  <b>
                    {box.w} × {box.h}px at {box.x},{box.y}
                  </b>
                  <span>Output</span>
                  <b>
                    {box.w + 2 * padPx} × {box.h + 2 * padPx}px
                  </b>
                </div>
              )}

              <p className={styles.toolNote}>
                Crops are recorded in the download log, the same as originals.
              </p>

              {error !== null && <p className={styles.toolError}>{error}</p>}

              <div className={styles.toolFooter}>
                <Button variant="ghost" onClick={() => setRect(FULL)}>
                  Reset
                </Button>
                <Button variant="primary" disabled={busy} onClick={() => void download()}>
                  {busy ? "Rendering…" : "Download crop"}
                </Button>
              </div>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}

/** Prefer the server's Content-Disposition name; fall back to the stem. */
function filenameFrom(response: Response, original: string, format: Format): string {
  const header = response.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded !== undefined) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      /* fall through to the local name */
    }
  }
  const stem = original.replace(/\.[^.]+$/, "") || "asset";
  return `${stem}-crop.${format}`;
}
