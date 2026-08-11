"use client";

/**
 * Public dropzone form (client island, Task A3): name + email + message +
 * multi-file input, POSTed as multipart FormData to /api/public/dropzone
 * (fetch — a route handler, not a server action, so the anonymous surface
 * stays a plain HTTP API the middleware already exempts).
 *
 * Client-side pre-checks (format allowlist, 200 MB cap, file count) reuse
 * the shared constants so the messages match the server's verdicts; the
 * route handler re-validates everything — this is UX, not security.
 * Includes the "company_website" honeypot field (hidden from humans).
 */
import { useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import {
  ACCEPT_ATTR,
  FORMATS_HINT,
  MAX_FILES_PER_SUBMISSION,
  MAX_FILE_BYTES,
  isAllowedFilename,
} from "@/lib/dropzone/constants";

interface FileError {
  filename: string;
  error: string;
}

interface SubmitResult {
  received: number;
  errors: FileError[];
}

export function DropzoneForm() {
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fileErrors, setFileErrors] = useState<FileError[]>([]);
  const [done, setDone] = useState<SubmitResult | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const form = event.currentTarget;
    const data = new FormData(form);
    const files = data.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);

    // Pre-flight checks mirror the server (shared constants).
    if (files.length === 0) {
      setError("Attach at least one file.");
      return;
    }
    if (files.length > MAX_FILES_PER_SUBMISSION) {
      setError(`Up to ${MAX_FILES_PER_SUBMISSION} files per submission, please.`);
      return;
    }
    const localErrors: FileError[] = [];
    for (const file of files) {
      if (!isAllowedFilename(file.name)) {
        localErrors.push({
          filename: file.name,
          error: "Unsupported format — images, PDF, PPTX and DOCX only.",
        });
      } else if (file.size > MAX_FILE_BYTES) {
        localErrors.push({ filename: file.name, error: "Larger than the 200 MB limit." });
      }
    }
    if (localErrors.length > 0) {
      setError("Some files can't be sent:");
      setFileErrors(localErrors);
      return;
    }

    setPending(true);
    setError(null);
    setFileErrors([]);
    try {
      const response = await fetch("/api/public/dropzone", { method: "POST", body: data });
      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; error?: string; received?: number; errors?: FileError[] }
        | null;

      if (!response.ok || !payload?.ok) {
        setError(payload?.error ?? "Something went wrong — please try again.");
        setFileErrors(payload?.errors ?? []);
        return;
      }
      setDone({ received: payload.received ?? files.length, errors: payload.errors ?? [] });
    } catch {
      setError("Could not reach the server — check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  if (done) {
    return (
      <div className="card sf-done">
        <span className="sf-done__check" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
            <path
              d="M4.5 12.5 10 18 19.5 7"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <h2 className="sf-done__title">Files received — thank you</h2>
        <p className="sf-done__text">
          {done.received} {done.received === 1 ? "file was" : "files were"} sent to the KPS
          team for review. We&rsquo;ll be in touch if we need anything else.
        </p>
        {done.errors.length > 0 && (
          <ul className="sf-file-errors" style={{ textAlign: "left" }}>
            {done.errors.map((fe) => (
              <li key={fe.filename}>
                {fe.filename}: {fe.error}
              </li>
            ))}
          </ul>
        )}
        <Button
          variant="ghost"
          onClick={() => {
            setDone(null);
            formRef.current?.reset();
          }}
        >
          Send more files
        </Button>
      </div>
    );
  }

  return (
    <form ref={formRef} className="sf-form" onSubmit={handleSubmit} noValidate>
      <div className="sf-field">
        <label className="sf-label" htmlFor="sf-name">
          Your name
        </label>
        <input id="sf-name" name="name" className="input" required maxLength={200} />
      </div>

      <div className="sf-field">
        <label className="sf-label" htmlFor="sf-email">
          Email
        </label>
        <input
          id="sf-email"
          name="email"
          type="email"
          className="input"
          required
          maxLength={320}
          placeholder="you@company.com"
        />
      </div>

      <div className="sf-field">
        <label className="sf-label" htmlFor="sf-message">
          Message <span style={{ opacity: 0.6, textTransform: "none", letterSpacing: 0 }}>(optional)</span>
        </label>
        <textarea
          id="sf-message"
          name="message"
          className="input sf-textarea"
          maxLength={2000}
          placeholder="What are these files, and who are they for?"
        />
      </div>

      <div className="sf-field">
        <label className="sf-label" htmlFor="sf-files">
          Files
        </label>
        <input
          id="sf-files"
          name="files"
          type="file"
          multiple
          required
          className="sf-file"
          accept={ACCEPT_ATTR}
        />
        <p className="sf-hint">{FORMATS_HINT}</p>
      </div>

      {/* Honeypot — humans never see it; bots that fill it are dropped. */}
      <div className="sf-hp" aria-hidden="true">
        <label htmlFor="sf-company-website">Company website</label>
        <input
          id="sf-company-website"
          name="company_website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
        />
      </div>

      {error && (
        <div role="alert">
          <p className="sf-error">{error}</p>
          {fileErrors.length > 0 && (
            <ul className="sf-file-errors">
              {fileErrors.map((fe) => (
                <li key={fe.filename}>
                  {fe.filename}: {fe.error}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="sf-actions">
        <Button type="submit" disabled={pending}>
          {pending ? "Sending…" : "Send files"}
        </Button>
        {pending && <span className="sf-hint">Uploading — large files can take a while…</span>}
      </div>
    </form>
  );
}
