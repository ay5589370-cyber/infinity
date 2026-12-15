export function InfinityLogo({ compact = false }) {
  return (
    <span className="inline-flex items-center gap-2 select-none">
      <svg
        width="28"
        height="28"
        viewBox="0 0 32 32"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <defs>
          <linearGradient
            id="infinity-brand-grad"
            x1="2"
            y1="8"
            x2="30"
            y2="24"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#FB7185" />
            <stop offset="55%" stopColor="#F43F5E" />
            <stop offset="100%" stopColor="#E11D48" />
          </linearGradient>
        </defs>
        <path
          d="M11.2 10.5C7.9 10.5 5.5 13 5.5 16C5.5 19 7.9 21.5 11.2 21.5C14.7 21.5 17.3 10.5 20.8 10.5C24.1 10.5 26.5 13 26.5 16C26.5 19 24.1 21.5 20.8 21.5C17.3 21.5 14.7 10.5 11.2 10.5Z"
          stroke="url(#infinity-brand-grad)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {!compact && (
        <span className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
          Infinity
        </span>
      )}
    </span>
  );
}
