/**
 * The + Flight button's icon: one screen of the brand's wall of screens (a framed screen with
 * lines of text, docs/BRAND.md) with a plus on its corner, in the button's own color. The plus
 * sits in a small cutout the button's fill shows through (styles/mission.css, .new-flight-badge).
 */
export function NewFlightIcon() {
  return (
    <svg
      className="new-flight-icon"
      viewBox="0 0 20 16"
      width="20"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <rect x="1" y="3.5" width="13" height="11" rx="2" strokeWidth="1.5" />
      <path d="M4 7.5h5.5M4 10.5h3.5" strokeWidth="1.6" />
      <circle className="new-flight-badge" cx="15.5" cy="4" r="4" stroke="none" />
      <path d="M15.5 1.5v5M13 4h5" strokeWidth="1.7" />
    </svg>
  );
}
