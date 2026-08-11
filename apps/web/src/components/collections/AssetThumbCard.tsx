/**
 * Minimal asset thumb card for zone B2 (collection detail + public share
 * grid). DELIBERATELY duplicated from the asset-bank zone's grid card rather
 * than imported — the task keeps the two zones decoupled; the GEOMETRY is
 * shared though: collections.css reproduces the measured Bynder tile
 * (docs/design-reference/tile-spec.md — 224px card, borderless white on a
 * two-layer shadow, 8:5 image area that never crops, format badge
 * bottom-right, 16px/400 caption on a 44px band). Change both files together.
 * Server-component safe; `action` slots a remove button / download link.
 */
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/Badge";

export interface AssetThumbCardProps {
  title: string;
  filename: string;
  /** Thumb image URL; null renders a quiet placeholder (no derivative yet). */
  thumbUrl: string | null;
  /** Uppercase format label (JPG / PNG / …). */
  format: string;
  /** Right side of the caption row (remove button, download link, …). */
  action?: ReactNode;
}

export function AssetThumbCard({ title, filename, thumbUrl, format, action }: AssetThumbCardProps) {
  return (
    <figure className="col-thumb">
      <div className="col-thumb__media">
        {thumbUrl ? (
          // Plain <img>: files come from our own route handlers; the Next
          // image optimizer adds nothing for locally served derivatives.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumbUrl} alt={title} loading="lazy" decoding="async" />
        ) : (
          <div className="col-thumb__placeholder" aria-hidden="true" />
        )}
        {format && <Badge className="col-thumb__format">{format}</Badge>}
      </div>
      <figcaption className="col-thumb__caption">
        <span className="col-thumb__name" title={filename}>
          {title}
        </span>
        {action}
      </figcaption>
    </figure>
  );
}
