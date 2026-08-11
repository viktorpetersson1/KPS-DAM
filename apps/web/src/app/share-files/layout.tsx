/**
 * Layout for the PUBLIC dropzone (/share-files) — anonymous visitors must
 * never see portal chrome (nav, search, Upload). Same scoped-override trick
 * as app/c/layout.tsx: the root layout renders <Header /> unconditionally
 * until the shell zone restructures into route groups, so this hides it for
 * exactly as long as a /share-files route is mounted.
 */
import type { ReactNode } from "react";

export default function ShareFilesLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <style>{`.site-header{display:none}`}</style>
      {children}
    </>
  );
}
