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
 * Heights are balanced optically, not mathematically — "mart." is a chunky
 * lowercase with a much larger x-height than the kps mark.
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
        style={{ height: 23, width: "auto", display: "block" }}
      />
    </span>
  );
}
