import { OTPInput, REGEXP_ONLY_DIGITS_AND_CHARS, type SlotProps } from "input-otp";

function OtpSlot({ char, hasFakeCaret, isActive }: SlotProps) {
  return (
    <div className={`pp-otp-slot ${isActive ? "is-active" : ""}`}>
      {char ? <span>{char}</span> : null}
      {hasFakeCaret && <span className="pp-otp-caret" aria-hidden="true" />}
    </div>
  );
}

export function OtpCodeInput({
  id,
  label,
  helperText,
  value,
  onChange,
  onComplete,
  maxLength = 8,
  splitAt = 4,
  disabled = false,
}: {
  id: string;
  label: string;
  helperText?: string;
  value: string;
  onChange: (next: string) => void;
  onComplete?: (code: string) => void;
  maxLength?: number;
  splitAt?: number;
  disabled?: boolean;
}) {
  return (
    <div className="pp-otp-wrap">
      <label className="pp-otp-label" htmlFor={id}>
        {label}
      </label>
      <OTPInput
        id={id}
        data-field="cloud-pairing-code"
        maxLength={maxLength}
        value={value}
        disabled={disabled}
        pattern={REGEXP_ONLY_DIGITS_AND_CHARS}
        pasteTransformer={(pasted) =>
          pasted
            .replace(/[^A-Za-z0-9]/g, "")
            .toUpperCase()
            .slice(0, maxLength)
        }
        onChange={(next) => onChange(next.toUpperCase())}
        onComplete={(completed) => onComplete?.(completed.toUpperCase())}
        containerClassName="pp-otp-container"
        aria-describedby={helperText ? `${id}-help` : undefined}
        render={({ slots }) => {
          const left = splitAt > 0 ? slots.slice(0, splitAt) : slots;
          const right = splitAt > 0 ? slots.slice(splitAt) : [];
          return (
            <>
              <div className="pp-otp-group">
                {left.map((slot, index) => (
                  <OtpSlot key={index} {...slot} />
                ))}
              </div>
              {right.length > 0 && (
                <>
                  <span className="pp-otp-sep" aria-hidden="true">
                    -
                  </span>
                  <div className="pp-otp-group">
                    {right.map((slot, index) => (
                      <OtpSlot key={index + splitAt} {...slot} />
                    ))}
                  </div>
                </>
              )}
            </>
          );
        }}
      />
      {helperText && (
        <p id={`${id}-help`} className="pp-otp-help">
          {helperText}
        </p>
      )}
    </div>
  );
}
