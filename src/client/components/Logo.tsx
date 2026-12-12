export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="8" fill="#111111" />
      <path
        d="M16 6L18.6 12.8L25.5 16L18.6 19.2L16 26L13.4 19.2L6.5 16L13.4 12.8L16 6Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}
