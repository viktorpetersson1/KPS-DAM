/**
 * GET /api/public/c/{token}/thumb/{assetId} — anonymous thumb for the public
 * share page (middleware exempts /api/public/*). The share token is
 * re-validated on EVERY request (revoked/expired → 404) and the asset must
 * be a member of the shared collection — no cross-collection probing.
 */
import {
  isShareMember,
  pickRendition,
  resolveCollectionShare,
  streamStorageObject,
} from "@/lib/collections/public";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ token: string; assetId: string }> },
) {
  const { token, assetId } = await ctx.params;

  const share = await resolveCollectionShare(token);
  if (!share) return new Response("Not found", { status: 404 });
  if (!(await isShareMember(share, assetId))) {
    return new Response("Not found", { status: 404 });
  }

  const rendition = await pickRendition(assetId, ["thumb", "preview"]);
  if (!rendition) return new Response("Not found", { status: 404 });

  return streamStorageObject(rendition.s3Key, {
    contentType: rendition.mime,
    // Short public cache keeps grids snappy while revocation still bites
    // within minutes.
    cacheControl: "public, max-age=300",
  });
}
