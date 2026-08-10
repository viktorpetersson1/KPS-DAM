/**
 * Button — navy primary / ghost secondary / inverse (white-on-navy surfaces),
 * styled by the .btn classes in globals.css (tokens: navy fill, 5px radius).
 *
 * Renders a <button> by default, or a Next <Link> when `href` is given — the
 * "Upload media" and "Go to all assets" controls are navigations, not actions.
 * Server-component safe (no hooks).
 */
import Link from "next/link";
import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
  ReactNode,
} from "react";

import { cx } from "@/lib/design";

export type ButtonVariant = "primary" | "ghost" | "inverse";
export type ButtonSize = "md" | "lg";

interface ButtonOwnProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
}

type ButtonAsButton = ButtonOwnProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children"> & {
    href?: undefined;
  };

type ButtonAsLink = ButtonOwnProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "children" | "href"> & {
    href: string;
  };

export type ButtonProps = ButtonAsButton | ButtonAsLink;

export function Button(props: ButtonProps) {
  const { variant = "primary", size = "md", className } = props;
  const cls = cx("btn", `btn--${variant}`, size === "lg" && "btn--lg", className);

  if (props.href !== undefined) {
    const { variant: _v, size: _s, className: _c, href, ...anchorProps } = props;
    return (
      <Link href={href} className={cls} {...anchorProps}>
        {props.children}
      </Link>
    );
  }

  const { variant: _v, size: _s, className: _c, href: _h, ...buttonProps } = props;
  return (
    <button type={props.type ?? "button"} {...buttonProps} className={cls}>
      {props.children}
    </button>
  );
}
