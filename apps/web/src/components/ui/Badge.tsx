/**
 * Badge — small pill label (gray count pills / format badges in the Bynder
 * grid; company chips on homepage cards). Server-component safe.
 */
import type { HTMLAttributes } from "react";

import { cx } from "@/lib/design";

export type BadgeVariant = "default" | "navy";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

export function Badge({ variant = "default", className, ...rest }: BadgeProps) {
  return <span {...rest} className={cx("badge", `badge--${variant}`, className)} />;
}
