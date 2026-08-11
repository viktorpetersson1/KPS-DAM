/**
 * /share-files — PUBLIC "Share your files" dropzone (Task A3; PLAN.md Part 1
 * "Portal CMS": Bynder's public upload page, rebuilt).
 *
 * Anonymous: middleware exempts /share-files; the layout hides portal
 * chrome. Branded minimal chrome matches the /c share pages (logo lockup
 * header + quiet footer — pub-* classes from collections.css). The form
 * itself is a client island posting to /api/public/dropzone; accepted files
 * land in the admin Inbox (status 'inbox'), never directly in the bank.
 */
import type { Metadata } from "next";

import { Logo } from "@/components/shell/Logo";

import { DropzoneForm } from "./DropzoneForm";

import "@/components/collections/collections.css";
import "./share-files.css";

export const metadata: Metadata = {
  title: "Share your files — KPS World Brand Portal",
  robots: { index: false },
};

export default function ShareFilesPage() {
  return (
    <>
      <header className="pub-header">
        <div className="container pub-header__inner">
          <span className="pub-header__brand">
            <Logo />
          </span>
          <span className="pub-header__divider" aria-hidden="true" />
          <h1 className="pub-header__title">Share your files</h1>
        </div>
      </header>

      <main className="container sf-main">
        <p className="sf-lede">
          Send photography, artwork or documents straight to the KPS marketing
          team. Tell us who you are, attach your files, and we&rsquo;ll review them
          before they join the brand library.
        </p>
        <DropzoneForm />
      </main>

      <footer className="pub-footer">
        Shared via the KPS World Brand Portal · © {new Date().getFullYear()} KPS
      </footer>
    </>
  );
}
