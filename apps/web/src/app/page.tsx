/**
 * Placeholder home page — proves the App Router entry point end to end
 * (middleware → session → page) before the real homepage lands in Phase 2
 * (hero carousel + search + curated collection cards + news teaser,
 * PLAN.md Part 1 "Portal CMS").
 *
 * Note: this route sits BEHIND the auth boundary (src/middleware.ts) — seeing
 * this page means Entra sign-in worked.
 */
/**
 * Brand navy from docs/design-reference/design-tokens.md (`navy`). Repeated
 * here (not imported from layout.tsx) because Next.js rejects extra named
 * exports from layout/page modules; the Phase 1 tokens module centralizes it.
 */
const NAVY = "#212C40";

export default function HomePage() {
  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "0.75rem",
        padding: "2rem",
        textAlign: "center",
      }}
    >
      <h1
        style={{
          margin: 0,
          color: NAVY,
          // Display serif per design tokens: Albra, hero 48px / weight 400.
          fontFamily: "Albra, Georgia, 'Times New Roman', serif",
          fontSize: "48px",
          fontWeight: 400,
        }}
      >
        KPS DAM — scaffold
      </h1>
      <p style={{ margin: 0, fontSize: "14px", opacity: 0.8 }}>
        In-house rebuild of brand.kpsworld.com — see <code>docs/PLAN.md</code>.
      </p>
    </main>
  );
}
