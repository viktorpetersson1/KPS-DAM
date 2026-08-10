"use client";

/**
 * "New Collection" — button + dialog (title → createCollection server action,
 * owner = session user). On success the action redirects to the new
 * collection's page; errors render inline under the field.
 */
import { useActionState, useState } from "react";

import { createCollection, type CreateCollectionState } from "@/lib/collections/actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";

const INITIAL_STATE: CreateCollectionState = {};

export function NewCollectionDialog() {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(createCollection, INITIAL_STATE);

  return (
    <>
      <Button onClick={() => setOpen(true)}>New collection</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="New collection">
        <form action={formAction} className="col-form">
          <label className="col-form__label" htmlFor="new-collection-title">
            Title
          </label>
          <Input
            id="new-collection-title"
            name="title"
            required
            maxLength={200}
            placeholder="e.g. KPS Dubai projects 2026"
            autoComplete="off"
          />
          {state.error && (
            <p className="col-form__error" role="alert">
              {state.error}
            </p>
          )}
          <div className="col-form__actions">
            <Button variant="ghost" type="button" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Creating…" : "Create collection"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
