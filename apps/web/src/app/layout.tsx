/**
 * Root layout — design-system shell (Task A4).
 *
 * globals.css carries the token layer (docs/design-reference/design-tokens.md)
 * and the component classes; the Header is the persistent portal chrome.
 * Styling decision: hand-rolled CSS custom properties (no Tailwind wiring —
 * see the note at the top of globals.css).
 */
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Header } from "@/components/shell/Header";

import "./globals.css";

/**
 * Fonts are declared as plain @font-face in globals.css against files in
 * /public/fonts — NOT next/font.
 *
 * Why: next/font emits a relative src ("../media/x.woff2") that the browser
 * resolves against the PAGE url under Turbopack dev, so every face 404'd and
 * silently fell back to Segoe UI. Self-hosted absolute paths ("/fonts/…")
 * cannot break that way, and they are also exactly where the licensed Sofia
 * Pro / Albra files will land — so nothing changes at that point except the
 * filenames.
 */

export const metadata: Metadata = {
  title: "KPS World Brand Portal",
  description:
    "KPS + Mart digital asset management — in-house rebuild of brand.kpsworld.com (see docs/PLAN.md).",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Header />
        {children}
      </body>
    </html>
  );
}
