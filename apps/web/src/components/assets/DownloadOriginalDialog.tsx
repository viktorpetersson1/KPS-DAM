"use client";

/**
 * DownloadOriginalDialog — the download-reason gate (Task B1, Bynder
 * audit-trail parity). "Download" on the ORIGINAL opens a dialog asking for
 * a reason (category select: tender|marketing|client|other + free-text
 * textarea); submit calls the requestOriginalDownload server action, which
 * inserts the download_events row and returns the gated
 * /api/files/originals/... URL; only then does the browser navigate to it.
 * Renditions are NOT gated — their rows link straight to /api/files.
 */

import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import { requestOriginalDownload } from "@/lib/assets/actions";
import {
  DOWNLOAD_REASON_LABELS,
  DOWNLOAD_REASON_VALUES,
  type DownloadReasonCategory,
} from "@/lib/assets/types";

import styles from "./assets.module.css";

export function DownloadOriginalDialog({
  assetId,
  filename,
}: {
  assetId: string;
  filename: string;
}) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<DownloadReasonCategory | "">("");
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setOpen(false);
    setPending(false);
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (category === "") {
      setError("Please choose a download reason.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const grant = await requestOriginalDownload({
        assetId,
        reasonCategory: category,
        reasonText: text.trim() === "" ? undefined : text.trim(),
      });
      if (!grant.ok) {
        setError(grant.error);
        setPending(false);
        return;
      }
      // Audit row is written — hand the gated URL to the browser. Plain
      // navigation (not fetch) so the attachment download streams natively.
      window.location.assign(grant.url);
      close();
    } catch {
      setError("Download failed — please try again.");
      setPending(false);
    }
  }

  return (
    <>
      <Button
        variant="primary"
        className={styles.fileBtn}
        onClick={() => setOpen(true)}
      >
        Download
      </Button>

      <Dialog open={open} onClose={close} title="Download original">
        <form className={styles.reasonForm} onSubmit={handleSubmit}>
          <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
            Downloads of original files are recorded. Tell us what{" "}
            <strong>{filename}</strong> will be used for.
          </p>

          <label className={styles.reasonLabel}>
            Reason
            <Select
              value={category}
              required
              onChange={(event) =>
                setCategory(event.target.value as DownloadReasonCategory | "")
              }
            >
              <option value="" disabled>
                Select a reason…
              </option>
              {DOWNLOAD_REASON_VALUES.map((value) => (
                <option key={value} value={value}>
                  {DOWNLOAD_REASON_LABELS[value]}
                </option>
              ))}
            </Select>
          </label>

          <label className={styles.reasonLabel}>
            Details (optional)
            <textarea
              className={`input ${styles.reasonTextarea}`}
              value={text}
              maxLength={2000}
              placeholder="e.g. Adidas tender submission, Q3 case study…"
              onChange={(event) => setText(event.target.value)}
            />
          </label>

          {error !== null && <p className={styles.formError}>{error}</p>}

          <div className={styles.formActions}>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={pending}>
              {pending ? "Preparing…" : "Download original"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
