/**
 * Dual-brand header lockup (Viktor, 2026-08-10): the portal serves both
 * brands, so the brand slot reads "kps | mart" — official wordmarks with a
 * thin divider.
 *
 * Sources (both from Bynder originals):
 *   kps  — cropped from "KPS logo horizontal.png" (KPS brandmark collection)
 *   mart — "KPS_Mart_logo Final.jpg" converted to a transparent navy PNG
 *          (inverted-luminance alpha), trimmed
 * Full lockups and full-res wordmarks live in /public/brand/.
 *
 * Sizing was derived from pixel measurements, then optically compensated:
 * mart's x-height mathematically matches kps at ~20px, but its ultra-bold
 * strokes read heavier, so it sits at 17px. Baselines are aligned to the
 * pixel (kps baseline 19.4px from top at 25px; mart's baseline is its canvas
 * bottom → marginTop 2.5px with flex-start). Verified against a rendered
 * 2x mock before shipping. Don't "fix" these numbers by eye in code review.
 *
 * Server-component safe (pure markup).
 */

/* eslint-disable @next/next/no-img-element -- tiny static /public PNGs */
export function Logo() {
  return (
    <span className="brand-lockup">
      <img
        src="/brand/kps-wordmark-header.png"
        alt="KPS"
        style={{ height: 25, width: "auto", display: "block" }}
      />
      <span className="brand-lockup__divider" aria-hidden="true" />
      <img
        src="/brand/mart-wordmark-header.png"
        alt="Mart"
        style={{ height: 17, width: "auto", display: "block", marginTop: 2.5 }}
      />
    </span>
  );
}
