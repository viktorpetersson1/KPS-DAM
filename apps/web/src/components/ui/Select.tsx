/**
 * Select — native <select> with a custom chevron, styled to tokens.
 * Options are passed as children (<option>…). Server-component safe.
 */
import type { Ref, SelectHTMLAttributes } from "react";

import { cx } from "@/lib/design";

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  ref?: Ref<HTMLSelectElement>;
  /** Class for the outer wrapper span (the <select> itself is unstyleable-ish). */
  className?: string;
}

export function Select({ className, ref, ...rest }: SelectProps) {
  return (
    <span className={cx("select", className)}>
      <select ref={ref} {...rest} />
      <svg
        className="select__chevron"
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M2.5 4.5 6 8l3.5-3.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
