/**
 * Dead-token page for /c/[token] — unknown, revoked or expired share links.
 * Client-facing: branded, quiet, no portal chrome (hidden by ../layout.tsx).
 */
import { Logo } from "@/components/shell/Logo";

import "@/components/collections/collections.css";

export default function ShareNotFound() {
  return (
    <main className="pub-dead">
      <span className="pub-header__brand" aria-hidden="true">
        <Logo withWordmark={false} />
      </span>
      <h1 className="pub-dead__title">This link is no longer available</h1>
      <p className="pub-dead__text">
        The shared collection may have been unpublished, or the link has
        expired. Please ask your KPS contact for a fresh link.
      </p>
    </main>
  );
}
