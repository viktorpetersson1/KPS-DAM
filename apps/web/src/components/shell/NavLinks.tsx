"use client";

/**
 * Primary navigation — Home / Assets / Collections with the Bynder-style
 * subtle gray pill on the active item. Client component only because active
 * state needs usePathname(); everything else in the header stays server.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";

import { cx } from "@/lib/design";

const LINKS = [
  { href: "/", label: "Home", exact: true },
  { href: "/media", label: "Assets", exact: false },
  { href: "/collections", label: "Collections", exact: false },
] as const;

export function NavLinks() {
  const pathname = usePathname() ?? "/";

  return (
    <nav className="site-nav" aria-label="Primary">
      {LINKS.map(({ href, label, exact }) => {
        const active = exact
          ? pathname === href
          : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            className={cx("nav-link", active && "nav-link--active")}
            aria-current={active ? "page" : undefined}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
