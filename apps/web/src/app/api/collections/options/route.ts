/**
 * GET /api/collections/options — collection picker data for the BatchBar
 * (Task A2). Session required (middleware default-deny + explicit check).
 * Read-side reuses B2's listCollectionOptions helper (import, don't
 * reimplement) — the same list the upload form's select shows.
 */

import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { listCollectionOptions } from "@/lib/collections/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  try {
    const collections = await listCollectionOptions();
    return NextResponse.json({ collections });
  } catch (error) {
    console.error("[/api/collections/options] query failed:", error);
    return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
  }
}
