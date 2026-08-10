/**
 * /upload — authenticated portal upload (zone B2; middleware gates the
 * route). Viewers see a read-only notice (task rule); contributors/admins
 * get the multi-file form. Originals + inline sharp derivatives land on
 * local storage; asset rows appear in /media immediately (derive_status
 * 'done' — no queue in the local-first MVP).
 */
import { auth } from "@/auth";
import { UploadForm } from "./UploadForm";
import { listCollectionOptions } from "@/lib/collections/queries";

import "@/components/collections/collections.css";

export const metadata = { title: "Upload media — KPS World Brand Portal" };

export default async function UploadPage() {
  const session = await auth();
  const role = session?.user?.role ?? "viewer";

  if (role === "viewer") {
    return (
      <main className="container up-page">
        <h1 className="col-title col-title--page">Upload media</h1>
        <p className="col-meta" style={{ marginTop: 12 }}>
          Your account is view-only. Ask an admin for contributor access to
          upload assets.
        </p>
      </main>
    );
  }

  let collections: Array<{ id: string; name: string }> = [];
  try {
    collections = await listCollectionOptions();
  } catch {
    // DB still starting — the form works without the collection select's
    // options; the action will surface a proper error if the DB is down.
  }

  return (
    <main className="container up-page">
      <div className="col-toolbar">
        <h1 className="col-title col-title--page">Upload media</h1>
      </div>
      <UploadForm collections={collections} />
    </main>
  );
}
