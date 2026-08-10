/**
 * KPS diamond logo — inline SVG recreation of the Bynder-portal mark:
 * a thin-stroke diamond inside a square outline, with the lowercase "kps"
 * wordmark alongside. Navy on white (inherits currentColor so it can sit on
 * navy grounds too). The licensed vector artwork replaces this at cutover;
 * keep the outer markup stable so only this file changes.
 *
 * Server-component safe (pure markup).
 */
export function Logo({ withWordmark = true }: { withWordmark?: boolean }) {
  return (
    <>
      <svg
        width="34"
        height="34"
        viewBox="0 0 40 40"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        {/* square outline */}
        <rect
          x="2.75"
          y="2.75"
          width="34.5"
          height="34.5"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        {/* diamond inscribed in the square */}
        <path
          d="M20 6.5 L33.5 20 L20 33.5 L6.5 20 Z"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      </svg>
      {withWordmark && <span className="site-header__wordmark">kps</span>}
    </>
  );
}
