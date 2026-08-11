"use client";

/**
 * Upload modal (Viktor, 2026-08-10): the round header CTA no longer navigates
 * to /upload — it opens the upload form in a centred dialog over the current
 * page. The /upload route stays for deep links; both render the same
 * UploadForm, whose server action redirects to /media on success (closing the
 * modal naturally with fresh content on screen).
 *
 * Native <dialog> for free focus-trap + Escape; backdrop click closes.
 */
import { useCallback, useEffect, useRef } from "react";

import { UploadForm } from "@/app/upload/UploadForm";

import "@/components/collections/collections.css";

/** Dispatch this on `window` to open the uploader from anywhere. */
export const OPEN_UPLOAD_EVENT = "kps:open-upload";

export interface UploadModalProps {
  collections: Array<{ id: string; name: string }>;
  /** Viewers get a read-only notice instead of the form. */
  canUpload: boolean;
}

export function UploadModal({ collections, canUpload }: UploadModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const open = useCallback(() => dialogRef.current?.showModal(), []);
  const close = useCallback(() => dialogRef.current?.close(), []);

  // Any surface can open the uploader without prop-drilling through the tree:
  // window.dispatchEvent(new Event(OPEN_UPLOAD_EVENT)). The homepage action
  // bar uses this; the header button calls open() directly.
  useEffect(() => {
    const onOpen = () => dialogRef.current?.showModal();
    window.addEventListener(OPEN_UPLOAD_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_UPLOAD_EVENT, onOpen);
  }, []);

  const onBackdropClick = useCallback((event: React.MouseEvent<HTMLDialogElement>) => {
    // A click on the <dialog> element itself (not its children) = backdrop.
    if (event.target === dialogRef.current) close();
  }, [close]);

  return (
    <>
      <button
        type="button"
        className="header-fab"
        aria-label="Upload media"
        title="Upload media"
        onClick={open}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 16V5m0 0 4.5 4.5M12 5 7.5 9.5"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M4.5 15.5v2.75c0 .69.56 1.25 1.25 1.25h12.5c.69 0 1.25-.56 1.25-1.25V15.5"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      </button>

      <dialog ref={dialogRef} className="upload-modal" onClick={onBackdropClick}>
        <div className="upload-modal__inner">
          <div className="upload-modal__head">
            <h2 className="upload-modal__title">Upload media</h2>
            <button
              type="button"
              className="upload-modal__close"
              aria-label="Close"
              onClick={close}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="m3.5 3.5 9 9m0-9-9 9"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
          {canUpload ? (
            <UploadForm collections={collections} />
          ) : (
            <p className="upload-modal__notice">
              Your account is view-only. Ask an admin for contributor access to
              upload assets.
            </p>
          )}
        </div>
      </dialog>
    </>
  );
}
