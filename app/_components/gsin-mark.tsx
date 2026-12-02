// GSIN mark: a shield enclosing three linked nodes (connected intelligence).
export function GsinMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M24 4 8 10v12c0 10.5 6.8 18.6 16 22 9.2-3.4 16-11.5 16-22V10L24 4Z" />
      <path d="m18 20 12 0M18 20l6 10M30 20l-6 10" />
      <circle cx="18" cy="20" r="2.5" fill="currentColor" />
      <circle cx="30" cy="20" r="2.5" fill="currentColor" />
      <circle cx="24" cy="30" r="2.5" fill="currentColor" />
    </svg>
  );
}
