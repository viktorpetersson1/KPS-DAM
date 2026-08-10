/**
 * Layout for the PUBLIC share surface (/c/*) — the client-facing product.
 *
 * The root layout renders the portal <Header /> unconditionally; clients
 * must never see portal chrome (nav, search, Upload). Restructuring the root
 * layout into route groups belongs to the shell zone, so until then this
 * layout hides the portal header with a scoped <style> override — it only
 * exists in the DOM while a /c/* route is mounted. The share page renders
 * its own minimal branded header (logo + collection title).
 */
import type { ReactNode } from "react";

export default function PublicShareLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <style>{`.site-header{display:none}`}</style>
      {children}
    </>
  );
}
