"use server";

/**
 * /inbox server actions (Task A3) — ADMIN ONLY moderation of dropzone
 * submissions. Thin shells: authorize (session role must be 'admin'), parse
 * the FormData, delegate to lib/inbox/mutations, revalidate.
 *
 * Plain-form contract (the Inbox page posts native <form>s — no client JS
 * required): hidden assetId/batchId + optional company/subtypeId selects.
 * Errors redirect back to /inbox?error=… so the page can show a quiet notice
 * (server actions that throw would hit the dev error overlay instead).
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { UUID_RE } from "@/lib/collections/share";

import {
  approveInboxAsset,
  approveInboxBatch,
  rejectInboxAsset,
  rejectInboxBatch,
  type ApproveOptions,
} from "./mutations";

/** Admin gate: /inbox mutations are moderator-only (task rule). */
async function requireAdmin(): Promise<void> {
  const session = await auth();
  if (session?.user?.role !== "admin") {
    throw new Error("Admin access required.");
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function uuidField(formData: FormData, name: string): string {
  const value = String(formData.get(name) ?? "").trim();
  if (!UUID_RE.test(value)) throw new Error(`Invalid ${name}.`);
  return value;
}

/** Optional quick-select fields shared by the approve actions. */
function approveOptions(formData: FormData): ApproveOptions {
  const options: ApproveOptions = {};
  const company = String(formData.get("company") ?? "").trim();
  if (company === "kps" || company === "mart") options.company = company;
  const subtypeId = String(formData.get("subtypeId") ?? "").trim();
  if (subtypeId !== "") {
    if (!UUID_RE.test(subtypeId)) throw new Error("Invalid sub-type selection.");
    options.subtypeId = subtypeId;
  }
  return options;
}

function finish(error?: string): never {
  revalidatePath("/inbox");
  revalidatePath("/media");
  redirect(error ? `/inbox?error=${encodeURIComponent(error)}` : "/inbox");
}

export async function approveAssetAction(formData: FormData): Promise<void> {
  await requireAdmin();
  let error: string | undefined;
  try {
    await approveInboxAsset(uuidField(formData, "assetId"), approveOptions(formData));
  } catch (err) {
    error = message(err);
  }
  finish(error);
}

export async function rejectAssetAction(formData: FormData): Promise<void> {
  await requireAdmin();
  let error: string | undefined;
  try {
    await rejectInboxAsset(uuidField(formData, "assetId"));
  } catch (err) {
    error = message(err);
  }
  finish(error);
}

export async function approveBatchAction(formData: FormData): Promise<void> {
  await requireAdmin();
  let error: string | undefined;
  try {
    const { company } = approveOptions(formData);
    const n = await approveInboxBatch(uuidField(formData, "batchId"), { company });
    if (n === 0) error = "Nothing left to approve in that batch.";
  } catch (err) {
    error = message(err);
  }
  finish(error);
}

export async function rejectBatchAction(formData: FormData): Promise<void> {
  await requireAdmin();
  let error: string | undefined;
  try {
    const n = await rejectInboxBatch(uuidField(formData, "batchId"));
    if (n === 0) error = "Nothing left to reject in that batch.";
  } catch (err) {
    error = message(err);
  }
  finish(error);
}
