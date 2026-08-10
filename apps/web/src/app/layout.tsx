/**
 * Root layout — scaffold placeholder so `next build` has an entry point.
 *
 * Styling is deliberately inline for now: the real shell (Tailwind config
 * seeded from docs/design-reference/design-tokens.md, licensed Albra +
 * Sofia Pro webfonts, header/nav parity with the live Bynder portal) lands in
 * Phase 1. Do not grow this file — grow the design system instead.
 */
import type { Metadata } from "next";
import type { ReactNode } from "react";

/**
 * Brand navy from docs/design-reference/design-tokens.md (`navy`).
 * Deliberately NOT exported: Next.js build-time type validation rejects
 * unknown named exports from layout/page modules. The Phase 1 design system
 * (Tailwind theme in packages/core or a tokens module) becomes the single
 * source of truth; until then the literal is repeated per file.
 */
const NAVY = "#212C40";

export const metadata: Metadata = {
  title: "KPS World — Brand Portal",
  description:
    "KPS + Mart digital asset management — in-house rebuild of brand.kpsworld.com (see docs/PLAN.md).",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          backgroundColor: "#FFFFFF", // white page ground (design token `white`)
          color: NAVY,
          // Sofia Pro is the licensed UI sans (README dependency #7); system
          // fallbacks carry the scaffold until the webfont license is confirmed.
          fontFamily:
            "'Sofia Pro', -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif",
        }}
      >
        {children}
      </body>
    </html>
  );
}
