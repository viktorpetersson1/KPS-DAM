/**
 * Input — text/search field styled to tokens (subtle border, 5px radius,
 * Sofia Pro stack 14px). Server-component safe; React 19 passes `ref` as a
 * regular prop, so no forwardRef wrapper is needed.
 */
import type { InputHTMLAttributes, Ref } from "react";

import { cx } from "@/lib/design";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  ref?: Ref<HTMLInputElement>;
}

export function Input({ className, ...rest }: InputProps) {
  return <input {...rest} className={cx("input", className)} />;
}
