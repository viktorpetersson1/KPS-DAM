"use client";

/**
 * Upload form (client island): multi-file image input + company select +
 * optional "add to collection" select, posting to the uploadAssets server
 * action. On full success the action redirects to /media; partial failures
 * come back as state and render inline.
 */
import { useActionState } from "react";

import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { uploadAssets, type UploadState } from "@/lib/upload/actions";

const INITIAL_STATE: UploadState = {};

export interface UploadFormProps {
  collections: Array<{ id: string; name: string }>;
}

export function UploadForm({ collections }: UploadFormProps) {
  const [state, formAction, pending] = useActionState(uploadAssets, INITIAL_STATE);

  return (
    <form action={formAction} className="up-form">
      <div className="up-field">
        <label className="up-label" htmlFor="upload-files">
          Files
        </label>
        <input
          id="upload-files"
          className="up-file"
          type="file"
          name="files"
          multiple
          required
          accept="image/*"
        />
        <p className="up-hint">
          Images only for now (JPG, PNG, WebP, …). Thumbnails and previews are
          generated automatically on upload.
        </p>
      </div>

      <div className="up-field">
        <label className="up-label" htmlFor="upload-company">
          Company
        </label>
        <Select id="upload-company" name="company" defaultValue="kps" required>
          <option value="kps">KPS</option>
          <option value="mart">Mart</option>
        </Select>
      </div>

      <div className="up-field">
        <label className="up-label" htmlFor="upload-collection">
          Add to collection <span className="up-hint">(optional)</span>
        </label>
        <Select id="upload-collection" name="collectionId" defaultValue="">
          <option value="">— None —</option>
          {collections.map((collection) => (
            <option key={collection.id} value={collection.id}>
              {collection.name}
            </option>
          ))}
        </Select>
      </div>

      {state.error && (
        <p className="up-error" role="alert">
          {state.uploaded ? `${state.uploaded} file(s) uploaded, but some failed — ` : ""}
          {state.error}
        </p>
      )}

      <div className="up-actions">
        <Button type="submit" disabled={pending}>
          {pending ? "Uploading…" : "Upload media"}
        </Button>
        {pending && <span className="up-hint">Processing images…</span>}
      </div>
    </form>
  );
}
