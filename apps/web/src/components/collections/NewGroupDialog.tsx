"use client";

/**
 * "New group" — button + dialog (name → createCollectionGroup server action,
 * owner = session user). Mirrors NewCollectionDialog; the action revalidates
 * /collections, so the list refreshes itself once the dialog closes.
 */
import { useActionState, useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import {
  createCollectionGroup,
  type GroupActionState,
} from "@/lib/collections/group-actions";

const INITIAL_STATE: GroupActionState = {};

export function NewGroupDialog() {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(createCollectionGroup, INITIAL_STATE);

  /* Close on success (the action revalidated the page behind the dialog). */
  useEffect(() => {
    if (state.ok) setOpen(false);
  }, [state.ok]);

  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        New group
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="New group">
        <form action={formAction} className="col-form">
          <label className="col-form__label" htmlFor="new-group-name">
            Name
          </label>
          <Input
            id="new-group-name"
            name="name"
            required
            maxLength={120}
            placeholder="e.g. Client shares 2026"
            autoComplete="off"
          />
          <p className="col-form__hint">
            A group is a folder of collections. A collection can sit in several
            groups; adding it to one never moves it out of another.
          </p>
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
              {pending ? "Creating…" : "Create group"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
