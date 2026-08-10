/**
 * Card — white ground, subtle border, 5px radius (tokens: "white cards,
 * subtle borders, no hover shadow"). Server-component safe.
 */
import type { HTMLAttributes } from "react";

import { cx } from "@/lib/design";

export type CardProps = HTMLAttributes<HTMLDivElement>;

export function Card({ className, ...rest }: CardProps) {
  return <div {...rest} className={cx("card", className)} />;
}

/** Padded inner section of a Card (16/20px). */
export function CardBody({ className, ...rest }: CardProps) {
  return <div {...rest} className={cx("card__body", className)} />;
}
