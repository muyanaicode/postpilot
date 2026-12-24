import NumberFlow from "@number-flow/react";

export function AnimatedCounter({
  value,
  max,
  suffix,
  className,
  title,
}: {
  value: number;
  max?: number;
  suffix?: string;
  className?: string;
  title?: string;
}) {
  return (
    <span className={`pp-counter ${className ?? ""}`.trim()} title={title}>
      <NumberFlow className="pp-counter-value" value={value} respectMotionPreference />
      {max !== undefined && (
        <span>
          /<NumberFlow className="pp-counter-value" value={max} respectMotionPreference />
        </span>
      )}
      {suffix && <span>{suffix}</span>}
    </span>
  );
}
