"use client";

/**
 * "Share with people" — internal sharing of a collection with named colleagues
 * (Task C, GAP 4). Distinct from the "Publish online" panel above it, which
 * mints an anonymous public link.
 *
 * Managers (the collection's owner or a portal admin) get the dialog: pick a
 * colleague, pick viewer/curator, Share — plus hairline rows for the current
 * members with a role toggle and a remove ×. Everyone else sees the quiet
 * read-only summary line only, and the dialog is not rendered at all for them
 * (no member list or colleague picker sitting unused in their DOM).
 *
 * Authorization here is presentation, not enforcement: every action in
 * lib/collections/sharing-actions.ts re-checks the session and ownership
 * server-side before it touches a row.
 */
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import type { CollectionMemberRow, ShareCandidate } from "@/lib/collections/queries";
import {
  removeCollectionMember,
  setCollectionMemberRole,
  shareCollectionWithUser,
  type ShareMemberState,
} from "@/lib/collections/sharing-actions";

const INITIAL_STATE: ShareMemberState = {};

const ROLE_LABELS = {
  viewer: "Can view",
  editor: "Can curate",
} as const;

export function ShareWithPeople({
  collectionId,
  canManage,
  members,
  candidates,
}: {
  collectionId: string;
  canManage: boolean;
  members: CollectionMemberRow[];
  candidates: ShareCandidate[];
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(
    shareCollectionWithUser,
    INITIAL_STATE,
  );

  const summary =
    members.length === 0
      ? "Not shared with anyone yet"
      : `Shared with ${members.length} ${members.length === 1 ? "person" : "people"}`;

  return (
    <div className="col-people">
      <div className="col-people__head">
        <span className="col-microlabel">People</span>
        <span className="col-people__summary">
          {summary}
          {members.length > 0 && (
            <>
              {" — "}
              {members
                .slice(0, 3)
                .map((member) => member.displayName)
                .join(", ")}
              {members.length > 3 ? ` +${members.length - 3}` : ""}
            </>
          )}
        </span>
        {canManage && (
          <Button variant="ghost" onClick={() => setOpen(true)}>
            Share with people
          </Button>
        )}
      </div>

      {canManage && (
        <Dialog open={open} onClose={() => setOpen(false)} title="Share with people">
          <form action={formAction} className="col-form">
            <input type="hidden" name="collectionId" value={collectionId} />
            <label className="col-form__label" htmlFor="share-user">
              Colleague
            </label>
            {candidates.length === 0 ? (
              <p className="col-note">
                Everyone in the portal already has access to this collection.
              </p>
            ) : (
              <div className="col-addrow">
                <Select
                  className="col-addrow__select"
                  id="share-user"
                  name="userId"
                  defaultValue=""
                  required
                >
                  <option value="" disabled>
                    Pick a colleague…
                  </option>
                  {candidates.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.displayName} — {candidate.email}
                    </option>
                  ))}
                </Select>
                <Select
                  className="col-addrow__role"
                  name="role"
                  defaultValue="viewer"
                  aria-label="Access level"
                >
                  <option value="viewer">{ROLE_LABELS.viewer}</option>
                  <option value="editor">{ROLE_LABELS.editor}</option>
                </Select>
                <Button type="submit" disabled={pending}>
                  {pending ? "Sharing…" : "Share"}
                </Button>
              </div>
            )}

            {state.error && (
              <p className="col-form__error" role="alert">
                {state.error}
              </p>
            )}
            {state.ok && !state.error && (
              <p className="col-form__ok" role="status">
                {state.ok}
              </p>
            )}
          </form>

          <div className="col-people__list">
            <span className="col-microlabel">Current access</span>
            {members.length === 0 ? (
              <p className="col-note">
                Nobody yet. Sharing here names a colleague and shows the collection
                in their “Shared with me”; publishing online is a separate, public
                link.
              </p>
            ) : (
              <ul className="col-rows col-rows--tight">
                {members.map((member) => (
                  <li key={member.userId} className="col-row">
                    <span className="col-row__main">
                      <span className="col-row__name">{member.displayName}</span>
                      <span className="col-row__sub">{member.email}</span>
                    </span>
                    <span className="col-row__meta">
                      <span className="col-row__role">{ROLE_LABELS[member.role]}</span>
                      <form
                        action={setCollectionMemberRole.bind(
                          null,
                          collectionId,
                          member.userId,
                          member.role === "viewer" ? "editor" : "viewer",
                        )}
                      >
                        <button type="submit" className="col-linkbtn">
                          {member.role === "viewer" ? "Make curator" : "Make viewer"}
                        </button>
                      </form>
                      <form
                        action={removeCollectionMember.bind(
                          null,
                          collectionId,
                          member.userId,
                        )}
                      >
                        <button
                          type="submit"
                          className="col-row__remove"
                          title={`Remove ${member.displayName}`}
                          aria-label={`Remove ${member.displayName} from this collection`}
                        >
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 12 12"
                            fill="none"
                            aria-hidden="true"
                          >
                            <path
                              d="M2 2l8 8M10 2L2 10"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeLinecap="round"
                            />
                          </svg>
                        </button>
                      </form>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
