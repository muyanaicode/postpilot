import { CalendarDays, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { DayPicker } from "react-day-picker";
import { enUS, zhCN } from "react-day-picker/locale";

function formatTimeValue(date: Date): string {
  const h = String(date.getHours()).padStart(2, "0");
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

function startOfToday(): Date {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return now;
}

export function ScheduleDatePicker({
  value,
  onChange,
  isZh,
  label,
  clearLabel,
  tomorrowLabel,
  timeLabel,
  placeholderLabel,
  disabled = false,
}: {
  value?: number;
  onChange: (nextTimestamp: number | undefined) => void;
  isZh: boolean;
  label: string;
  clearLabel: string;
  tomorrowLabel: string;
  timeLabel: string;
  placeholderLabel: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const timeInputId = useId();
  const selectedDate = useMemo(() => (value ? new Date(value) : undefined), [value]);
  const [timeText, setTimeText] = useState(() => (selectedDate ? formatTimeValue(selectedDate) : "09:00"));

  const applyDateAndTime = (date: Date, timeStr: string) => {
    const [rawH, rawM] = timeStr.split(":").map((part) => Number(part));
    const hours = Number.isFinite(rawH) ? Math.min(23, Math.max(0, rawH)) : 9;
    const minutes = Number.isFinite(rawM) ? Math.min(59, Math.max(0, rawM)) : 0;
    const next = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes, 0, 0);
    onChange(next.getTime());
  };

  const formatted = selectedDate
    ? selectedDate.toLocaleString(isZh ? "zh-CN" : "en-US", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : placeholderLabel;

  return (
    <div className="pp-date-picker" data-schedule-picker>
      <div className="pp-date-picker-trigger-row">
        <button
          type="button"
          data-action="toggle-schedule-calendar"
          disabled={disabled}
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}>
          <CalendarDays size={15} aria-hidden="true" />
          <span>
            {label}: {formatted}
          </span>
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            const tomorrow = startOfToday();
            tomorrow.setDate(tomorrow.getDate() + 1);
            setTimeText("09:00");
            applyDateAndTime(tomorrow, "09:00");
          }}>
          {tomorrowLabel}
        </button>
        {value !== undefined && (
          <button
            type="button"
            disabled={disabled}
            aria-label={clearLabel}
            onClick={() => {
              onChange(undefined);
              setOpen(false);
            }}>
            <X size={14} aria-hidden="true" />
            <span>{clearLabel}</span>
          </button>
        )}
      </div>
      {open && (
        <fieldset className="pp-date-picker-panel" aria-label={label}>
          <DayPicker
            className="pp-rdp"
            mode="single"
            locale={isZh ? zhCN : enUS}
            selected={selectedDate}
            disabled={{ before: startOfToday() }}
            onSelect={(day) => {
              if (!day) {
                onChange(undefined);
                return;
              }
              applyDateAndTime(day, timeText);
            }}
          />
          <div className="pp-date-time-row">
            <label htmlFor={timeInputId}>{timeLabel}</label>
            <input
              id={timeInputId}
              type="time"
              value={selectedDate ? formatTimeValue(selectedDate) : timeText}
              onChange={(event) => {
                const nextTime = event.target.value || "09:00";
                setTimeText(nextTime);
                const base = selectedDate ?? startOfToday();
                applyDateAndTime(base, nextTime);
              }}
            />
          </div>
        </fieldset>
      )}
    </div>
  );
}
