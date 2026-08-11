/**
 * POST /api/public/dropzone — anonymous "Share your files" submissions
 * (Task A3; PLAN.md Part 1 "Portal CMS" + Part 3 "Uploads/dropzone").
 *
 * PUBLIC: middleware exempts /api/public/*. Defenses, in order:
 *   1. honeypot field  — bots that fill "company_website" get a silent OK
 *   2. per-IP rate limit — 20 requests / 10 min (lib/dropzone/rate-limit)
 *   3. TODO(turnstile)  — Cloudflare Turnstile token verification lands HERE
 *      in production (verify form field `cf-turnstile-response` against
 *      https://challenges.cloudflare.com/turnstile/v0/siteverify before any
 *      parsing), backed by WAF rate rules + GuardDuty scan on the quarantine
 *      bucket (PLAN.md security non-negotiables).
 *   4. strict input validation — name/email required, extension allowlist
 *      (images/PDF/PPTX/DOCX), 200 MB/file, ≤20 files.
 *
 * Accepted files land as status='inbox' assets grouped under one
 * upload_batches row — admin moderation in /inbox releases them to the bank.
 */
import { NextResponse } from "next/server";

import {
  MAX_FILES_PER_SUBMISSION,
  MAX_FILE_BYTES,
  isAllowedFilename,
} from "@/lib/dropzone/constants";
import { ingestDropzoneSubmission } from "@/lib/dropzone/ingest";
import { checkRateLimit, clientIpFrom } from "@/lib/dropzone/rate-limit";
import { notifyInboxSubmission } from "@/lib/notifications/create";

/** Multi-hundred-MB multiparts need the node runtime (Buffer + sharp). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function bad(status: number, error: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ ok: false, error, ...extra }, { status });
}

export async function POST(request: Request): Promise<NextResponse> {
  // --- rate limit (before body parsing: cheap rejection first) -------------
  const ip = clientIpFrom(request.headers);
  const rate = checkRateLimit(ip);
  if (!rate.allowed) {
    return NextResponse.json(
      { ok: false, error: "Too many submissions — please try again later." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return bad(400, "Expected a multipart form submission.");
  }

  // --- honeypot: real users never see/fill this hidden field ---------------
  const honeypot = String(form.get("company_website") ?? "").trim();
  if (honeypot !== "") {
    // Pretend success so bots learn nothing; nothing is stored.
    return NextResponse.json({ ok: true, received: 0 });
  }

  // TODO(turnstile): verify the Cloudflare Turnstile token here in production
  // (form field "cf-turnstile-response" → siteverify with TURNSTILE_SECRET);
  // reject the submission when verification fails.

  // --- submitter fields -----------------------------------------------------
  const name = String(form.get("name") ?? "").trim();
  const email = String(form.get("email") ?? "").trim();
  const note = String(form.get("message") ?? "").trim();

  if (name === "" || name.length > 200) {
    return bad(400, "Please tell us your name.");
  }
  if (!EMAIL_RE.test(email) || email.length > 320) {
    return bad(400, "Please provide a valid email address.");
  }
  if (note.length > 2000) {
    return bad(400, "The message is too long (max 2000 characters).");
  }

  // --- files ------------------------------------------------------------------
  const files = form
    .getAll("files")
    .filter((f): f is File => f instanceof File && f.size > 0);

  if (files.length === 0) {
    return bad(400, "Attach at least one file.");
  }
  if (files.length > MAX_FILES_PER_SUBMISSION) {
    return bad(400, `Too many files — up to ${MAX_FILES_PER_SUBMISSION} per submission.`);
  }

  const rejected: Array<{ filename: string; error: string }> = [];
  const accepted: File[] = [];
  for (const file of files) {
    if (!isAllowedFilename(file.name)) {
      rejected.push({
        filename: file.name,
        error: "Unsupported format — images, PDF, PPTX and DOCX only.",
      });
    } else if (file.size > MAX_FILE_BYTES) {
      rejected.push({ filename: file.name, error: "Larger than the 200 MB limit." });
    } else {
      accepted.push(file);
    }
  }

  if (accepted.length === 0) {
    return bad(400, "None of the files could be accepted.", { errors: rejected });
  }

  try {
    const result = await ingestDropzoneSubmission({
      guestName: name,
      guestEmail: email,
      note: note === "" ? null : note,
      files: accepted,
    });

    // GAP 9: tell the admins something is waiting in /inbox. Never let a
    // notification failure turn a stored submission into a 500 for the guest.
    try {
      await notifyInboxSubmission({ guestName: name, count: result.saved.length });
    } catch (err) {
      console.warn("[/api/public/dropzone] notification failed:", err);
    }

    return NextResponse.json({
      ok: true,
      batchId: result.batchId,
      received: result.saved.length,
      errors: [...rejected, ...result.errors],
    });
  } catch (error) {
    console.error("[/api/public/dropzone] ingest failed:", error);
    return bad(500, "Something went wrong storing your files — please try again.");
  }
}
