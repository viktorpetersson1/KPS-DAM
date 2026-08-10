/**
 * Minimal asset thumb card for zone B2 (collection detail + public share
 * grid). DELIBERATELY duplicated from the asset-bank zone's grid card rather
 * than imported — the task keeps the two zones decoupled; markup mirrors the
 * Bynder grid look (thumb, filename caption 14px, format badge bottom-right).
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
          <img src={thumbUrl} alt={title} loading="lazy" />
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
