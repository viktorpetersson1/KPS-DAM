/**
 * Design tokens as TypeScript constants — the JS-side mirror of the CSS custom
 * properties declared in src/app/globals.css (single visual source of truth:
 * docs/design-reference/design-tokens.md, extracted from the live Bynder
 * portal 2026-08-10).
 *
 * Use the CSS variables (`var(--navy)`) in stylesheets; reach for these
 * constants only where CSS variables cannot go (canvas drawing, email
 * templates, OG-image generation, inline SVG attributes rendered outside the
 * DOM cascade).
 */

export const tokens = {
  colors: {
    navy: "#212C40",
    white: "#FFFFFF",
    text: "#212C40",
    muted: "rgba(0,34,51,.8)",
    border: "#E4E7EB",
    pill: "#EEF1F4",
  },
  fonts: {
    /** Display serif — Albra (license pending; Georgia stack carries fallback). */
    serif: "'Albra', Georgia, 'Times New Roman', serif",
    /** UI sans — Sofia Pro (license pending; system stack carries fallback). */
    sans: "'Sofia Pro', 'Sofia Sans', system-ui, -apple-system, 'Segoe UI', sans-serif",
  },
  /** Button/card corner radius (Bynder parity). */
  radius: "5px",
} as const;

export type DesignTokens = typeof tokens;

/**
 * Tiny className joiner (the utility layer's only JS helper — we deliberately
 * avoid a clsx dependency). Falsy segments are dropped:
 *   cx("btn", isPrimary && "btn--primary", className)
 */
export function cx(
  ...parts: Array<string | false | null | undefined>
): string {
  return parts.filter(Boolean).join(" ");
}
