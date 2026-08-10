/**
 * KPS logo — the OFFICIAL wordmark from the Bynder "KPS brandmark" collection
 * ("KPS logo horizontal.png", asset E2C44596-A781-4522-BC298031BFD5A60F),
 * cropped to the wordmark per Viktor's direction (2026-08-10): the header
 * shows just "kps", no diamond brand device.
 *
 * Files in /public/brand/:
 *   kps-wordmark-header.png — 2x-retina crop used here (height 112px → 28px)
 *   kps-wordmark.png        — full-resolution wordmark
 *   kps-logo-horizontal.png / kps-logo-vertical.png — full lockups (kept for
 *   share pages, favicons, print exports)
 *
 * Server-component safe (pure markup).
 */
export function Logo({ height = 26 }: { height?: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static /public
    // asset, exact pixels wanted; the optimizer adds nothing for a 5KB PNG.
    <img
      src="/brand/kps-wordmark-header.png"
      alt="KPS"
      height={height}
      style={{ height, width: "auto", display: "block" }}
    />
  );
}
