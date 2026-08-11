"use client";

/**
 * "Add a collection to this group" — one quiet hairline row at the foot of a
 * group's list: a native select of the collections not already filed here,
 * plus Add. Rendered only for the group's owner or a portal admin; the server
 * action re-checks that anyway (lib/collections/authz.ts).
 */
import { useActionState, useEffect, useRef } from "react";

import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import {
  addCollectionToGroup,
  type GroupActionState,
} from "@/lib/collections/group-actions";

const INITIAL_STATE: GroupActionState = {};

export function AddCollectionToGroup({
  groupId,
  options,
}: {
  groupId: string;
  options: Array<{ id: string; name: string }>;
}) {
  const [state, formAction, pending] = useActionState(addCollectionToGroup, INITIAL_STATE);
  const formRef = useRef<HTMLFormElement>(null);

  /* Reset the picker after a successful add so the next one starts clean. */
  useEffect(() => {
    if (state.ok) formRef.current?.reset();
  }, [state.ok]);

  if (options.length === 0) {
    return (
      <p className="col-note">Every collection is already in this group.</p>
    );
  }

  return (
    <form ref={formRef} action={formAction} className="col-addrow">
      <input type="hidden" name="groupId" value={groupId} />
      <label className="sr-only" htmlFor={`add-to-group-${groupId}`}>
        Collection to add
      </label>
      <Select
        className="col-addrow__select"
        id={`add-to-group-${groupId}`}
        name="collectionId"
        defaultValue=""
        required
      >
        <option value="" disabled>
          Add a collection…
        </option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </Select>
      <Button variant="ghost" type="submit" disabled={pending}>
        {pending ? "Adding…" : "Add"}
      </Button>
      {state.error && (
        <span className="col-form__error" role="alert">
          {state.error}
        </span>
      )}
    </form>
  );
}
