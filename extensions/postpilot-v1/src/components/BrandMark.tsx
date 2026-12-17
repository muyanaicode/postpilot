// PostPilot v1.0 — Formation Wing ("Prism Pilot") Brand Mark component.
// Strictly uses CSS custom properties (oklch tokens defined in tokens.css) with zero hardcoded hex literals.
import type React from "react";
import { useId } from "react";

export interface BrandMarkProps {
  size?: number;
  className?: string;
}

export function BrandMark({ size = 30, className }: BrandMarkProps): React.JSX.Element {
  const uid = useId();
  const bgId = `pp-brand-bg-${uid}`;
  const rimId = `pp-brand-rim-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      aria-hidden="true"
      className={className ? `pp-brand-svg ${className}` : "pp-brand-svg"}>
      <defs>
        <linearGradient id={bgId} x1="64" y1="6" x2="64" y2="122" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--brand-sq-top)" />
          <stop offset="100%" stopColor="var(--brand-sq-bot)" />
        </linearGradient>
        <linearGradient id={rimId} x1="64" y1="6" x2="64" y2="122" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--brand-sq-rim)" />
          <stop offset="100%" stopColor="transparent" />
        </linearGradient>
      </defs>
      <path
        d="M64 6 C105 6 122 23 122 64 C122 105 105 122 64 122 C23 122 6 105 6 64 C6 23 23 6 64 6 Z"
        fill={`url(#${bgId})`}
      />
      <path
        d="M64 7.5 C103.8 7.5 120.5 24.2 120.5 64 C120.5 103.8 103.8 120.5 64 120.5 C24.2 120.5 7.5 103.8 7.5 64 C7.5 24.2 24.2 7.5 64 7.5 Z"
        stroke={`url(#${rimId})`}
        strokeWidth="1.5"
      />
      <rect x="33" y="28" width="15" height="72" rx="5.5" fill="var(--brand-wing-1)" />
      <path d="M53 28 H77 C90.5 28 98.5 34.2 96.8 43.2 C95.4 50.2 88.8 52 79.5 52 H53 Z" fill="var(--brand-wing-1)" />
      <path d="M53 57 H83.5 C91 57 93.2 63.6 88.2 69.2 C85.4 72.4 81.2 74 75.5 74 H53 Z" fill="var(--brand-wing-2)" />
      <path d="M53 79 H70.5 C76.2 79 77.8 84.4 73.6 88.8 C71.4 91.1 68.4 92 64.5 92 H53 Z" fill="var(--brand-wing-3)" />
    </svg>
  );
}
