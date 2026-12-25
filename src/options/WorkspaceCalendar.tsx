import {
  AlertCircle,
  Calendar as CalendarIcon,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileEdit,
  GripVertical,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { type DragEvent, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLocale } from "~postpilot/i18n";
import { getPlatformDisplayLabel } from "~postpilot/platform-limits";
import PlatformLogo from "./PlatformLogo";

export type CalendarViewMode = "month" | "week";

export interface CalendarJob {
  id: string;
  platform: string;
  title: string;
  content?: string;
  accountName?: string;
  groupId?: string;
  status: string;
  scheduledAt: string;
  contentType?: "dynamic" | "article" | "video" | "podcast";
  resultUrl?: string;
  humanActionReason?: string;
  lastError?: string;
}

export interface CalendarGroup {
  id: string;
  name: string;
  accountCount?: number;
  platforms?: string[];
}

export interface CalendarFestival {
  dateKey: string;
  name: string;
  kind: "solar_term" | "cn_marketing" | "global_marketing";
}

export interface WorkspaceCalendarProps {
  jobs: CalendarJob[];
  groups: CalendarGroup[];
  isEn?: boolean;
  loading?: boolean;
  onReschedule: (jobId: string, newScheduledAtIso: string, keepTime: boolean) => Promise<void> | void;
  onToggleMode: (jobId: string, mode: "draft" | "schedule") => Promise<void> | void;
  onEditJob: (job: CalendarJob) => void;
  onCancelJob: (jobId: string) => Promise<void> | void;
  onRefresh: () => Promise<void> | void;
  onCreateForDate: (dateIso: string) => void;
}

// ---------------------------------------------------------------------------
// Clean-room mathematical 24 solar terms + curated 2025-2027 marketing dates
// ---------------------------------------------------------------------------

const SOLAR_TERM_DEFS: ReadonlyArray<{ deg: number; zh: string; en: string; approxMonth: number; approxDay: number }> =
  [
    { deg: 285, zh: "小寒", en: "Minor Cold", approxMonth: 1, approxDay: 5 },
    { deg: 300, zh: "大寒", en: "Major Cold", approxMonth: 1, approxDay: 20 },
    { deg: 315, zh: "立春", en: "Start of Spring", approxMonth: 2, approxDay: 4 },
    { deg: 330, zh: "雨水", en: "Rain Water", approxMonth: 2, approxDay: 19 },
    { deg: 345, zh: "惊蛰", en: "Awakening of Insects", approxMonth: 3, approxDay: 5 },
    { deg: 0, zh: "春分", en: "Spring Equinox", approxMonth: 3, approxDay: 20 },
    { deg: 15, zh: "清明", en: "Qingming", approxMonth: 4, approxDay: 4 },
    { deg: 30, zh: "谷雨", en: "Grain Rain", approxMonth: 4, approxDay: 20 },
    { deg: 45, zh: "立夏", en: "Start of Summer", approxMonth: 5, approxDay: 5 },
    { deg: 60, zh: "小满", en: "Grain Buds", approxMonth: 5, approxDay: 21 },
    { deg: 75, zh: "芒种", en: "Grain in Ear", approxMonth: 6, approxDay: 5 },
    { deg: 90, zh: "夏至", en: "Summer Solstice", approxMonth: 6, approxDay: 21 },
    { deg: 105, zh: "小暑", en: "Minor Heat", approxMonth: 7, approxDay: 7 },
    { deg: 120, zh: "大暑", en: "Major Heat", approxMonth: 7, approxDay: 22 },
    { deg: 135, zh: "立秋", en: "Start of Autumn", approxMonth: 8, approxDay: 7 },
    { deg: 150, zh: "处暑", en: "End of Heat", approxMonth: 8, approxDay: 23 },
    { deg: 165, zh: "白露", en: "White Dew", approxMonth: 9, approxDay: 7 },
    { deg: 180, zh: "秋分", en: "Autumn Equinox", approxMonth: 9, approxDay: 23 },
    { deg: 195, zh: "寒露", en: "Cold Dew", approxMonth: 10, approxDay: 8 },
    { deg: 210, zh: "霜降", en: "Frost's Descent", approxMonth: 10, approxDay: 23 },
    { deg: 225, zh: "立冬", en: "Start of Winter", approxMonth: 11, approxDay: 7 },
    { deg: 240, zh: "小雪", en: "Minor Snow", approxMonth: 11, approxDay: 22 },
    { deg: 255, zh: "大雪", en: "Major Snow", approxMonth: 12, approxDay: 7 },
    { deg: 270, zh: "冬至", en: "Winter Solstice", approxMonth: 12, approxDay: 21 },
  ];

const FIXED_MARKETING_DATES: ReadonlyArray<{
  mmdd: string;
  zh: string;
  en: string;
  kind: "cn_marketing" | "global_marketing";
}> = [
  { mmdd: "01-01", zh: "元旦", en: "New Year's Day", kind: "global_marketing" },
  { mmdd: "02-14", zh: "情人节", en: "Valentine's Day", kind: "global_marketing" },
  { mmdd: "03-08", zh: "女神节", en: "Women's Day", kind: "cn_marketing" },
  { mmdd: "05-01", zh: "劳动节", en: "Labor Day", kind: "cn_marketing" },
  { mmdd: "05-04", zh: "青年节", en: "Youth Day", kind: "cn_marketing" },
  { mmdd: "05-20", zh: "520 营销日", en: "520 Love Day", kind: "cn_marketing" },
  { mmdd: "06-01", zh: "儿童节", en: "Children's Day", kind: "cn_marketing" },
  { mmdd: "06-18", zh: "618 大促", en: "618 Mid-Year Sale", kind: "cn_marketing" },
  { mmdd: "10-01", zh: "国庆节", en: "National Day", kind: "cn_marketing" },
  { mmdd: "10-31", zh: "万圣节", en: "Halloween", kind: "global_marketing" },
  { mmdd: "11-11", zh: "双11 大促", en: "11.11 Shopping Day", kind: "cn_marketing" },
  { mmdd: "12-12", zh: "双12 大促", en: "12.12 Sale", kind: "cn_marketing" },
  { mmdd: "12-25", zh: "圣诞节", en: "Christmas", kind: "global_marketing" },
  { mmdd: "12-31", zh: "跨年夜", en: "New Year's Eve", kind: "global_marketing" },
];

const CURATED_LUNAR_MARKETING_DATES: Record<number, ReadonlyArray<{ mmdd: string; zh: string; en: string }>> = {
  2025: [
    { mmdd: "01-29", zh: "春节", en: "Lunar New Year" },
    { mmdd: "02-12", zh: "元宵节", en: "Lantern Festival" },
    { mmdd: "05-31", zh: "端午节", en: "Dragon Boat Festival" },
    { mmdd: "08-29", zh: "七夕", en: "Qixi Festival" },
    { mmdd: "10-06", zh: "中秋节", en: "Mid-Autumn Festival" },
    { mmdd: "10-29", zh: "重阳节", en: "Double Ninth" },
  ],
  2026: [
    { mmdd: "02-17", zh: "春节", en: "Lunar New Year" },
    { mmdd: "03-03", zh: "元宵节", en: "Lantern Festival" },
    { mmdd: "06-19", zh: "端午节", en: "Dragon Boat Festival" },
    { mmdd: "08-19", zh: "七夕", en: "Qixi Festival" },
    { mmdd: "09-25", zh: "中秋节", en: "Mid-Autumn Festival" },
    { mmdd: "10-18", zh: "重阳节", en: "Double Ninth" },
  ],
  2027: [
    { mmdd: "02-06", zh: "春节", en: "Lunar New Year" },
    { mmdd: "02-20", zh: "元宵节", en: "Lantern Festival" },
    { mmdd: "06-09", zh: "端午节", en: "Dragon Boat Festival" },
    { mmdd: "08-08", zh: "七夕", en: "Qixi Festival" },
    { mmdd: "09-15", zh: "中秋节", en: "Mid-Autumn Festival" },
    { mmdd: "10-08", zh: "重阳节", en: "Double Ninth" },
  ],
};

function toJulianDayUTC(year: number, month: number, day: number): number {
  const ms = Date.UTC(year, month - 1, day, 0, 0, 0);
  return ms / 86_400_000 + 2440587.5;
}

function solarApparentLongitudeDeg(jd: number): number {
  const t = (jd - 2451545.0) / 36525;
  const rad = Math.PI / 180;
  const l0 = (280.46646 + 36000.76983 * t + 0.0003032 * t * t) % 360;
  const m = 357.52911 + 35999.05029 * t - 0.0001537 * t * t;
  const c =
    (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(m * rad) +
    (0.019993 - 0.000101 * t) * Math.sin(2 * m * rad) +
    0.000289 * Math.sin(3 * m * rad);
  const omega = 125.04 - 1934.136 * t;
  const lambda = l0 + c - 0.00569 - 0.00478 * Math.sin(omega * rad);
  return ((lambda % 360) + 360) % 360;
}

function solveSolarTermDateKey(year: number, targetDeg: number, approxMonth: number, approxDay: number): string {
  let jd = toJulianDayUTC(year, approxMonth, approxDay);
  for (let i = 0; i < 5; i += 1) {
    const current = solarApparentLongitudeDeg(jd);
    let diff = targetDeg - current;
    if (diff > 180) diff -= 360;
    if (diff < -180) diff += 360;
    jd += (diff / 360) * 365.2422;
    if (Math.abs(diff) < 0.0005) break;
  }
  // Convert to UTC+8 calendar date (standard solar term reference timezone)
  const bjMs = (jd - 2440587.5) * 86_400_000 + 8 * 3_600_000;
  const d = new Date(bjMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function nthWeekdayOfMonth(year: number, monthIndex: number, weekday: number, nth: number): Date {
  const first = new Date(year, monthIndex, 1);
  const offset = (weekday - first.getDay() + 7) % 7;
  return new Date(year, monthIndex, 1 + offset + (nth - 1) * 7);
}

function formatDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatTimeHM(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function getCleanRoomFestivalsForYear(year: number, isEn: boolean): Map<string, CalendarFestival[]> {
  const map = new Map<string, CalendarFestival[]>();
  const push = (dateKey: string, name: string, kind: CalendarFestival["kind"]) => {
    const list = map.get(dateKey) ?? [];
    if (!list.some((item) => item.name === name)) {
      list.push({ dateKey, name, kind });
      map.set(dateKey, list);
    }
  };

  for (const term of SOLAR_TERM_DEFS) {
    const dateKey = solveSolarTermDateKey(year, term.deg, term.approxMonth, term.approxDay);
    push(dateKey, isEn ? term.en : term.zh, "solar_term");
  }

  for (const fixed of FIXED_MARKETING_DATES) {
    push(`${year}-${fixed.mmdd}`, isEn ? fixed.en : fixed.zh, fixed.kind);
  }

  const lunar = CURATED_LUNAR_MARKETING_DATES[year] ?? [];
  for (const item of lunar) {
    push(`${year}-${item.mmdd}`, isEn ? item.en : item.zh, "cn_marketing");
  }

  // Computed global floating creator marketing dates
  const mothersDay = nthWeekdayOfMonth(year, 4, 0, 2); // 2nd Sun of May
  const fathersDay = nthWeekdayOfMonth(year, 5, 0, 3); // 3rd Sun of Jun
  const thanksgiving = nthWeekdayOfMonth(year, 10, 4, 4); // 4th Thu of Nov
  const blackFriday = new Date(thanksgiving.getFullYear(), thanksgiving.getMonth(), thanksgiving.getDate() + 1);
  const cyberMonday = new Date(thanksgiving.getFullYear(), thanksgiving.getMonth(), thanksgiving.getDate() + 4);

  push(formatDateKey(mothersDay), isEn ? "Mother's Day" : "母亲节", "global_marketing");
  push(formatDateKey(fathersDay), isEn ? "Father's Day" : "父亲节", "global_marketing");
  push(formatDateKey(thanksgiving), isEn ? "Thanksgiving" : "感恩节", "global_marketing");
  push(formatDateKey(blackFriday), isEn ? "Black Friday" : "黑五大促", "global_marketing");
  push(formatDateKey(cyberMonday), isEn ? "Cyber Monday" : "网一大促", "global_marketing");

  return map;
}

function getMondayStart(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function buildMonthGridDays(anchor: Date): Date[] {
  const firstOfMonth = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const start = getMondayStart(firstOfMonth);
  const days: Date[] = [];
  for (let i = 0; i < 42; i += 1) {
    days.push(addDays(start, i));
  }
  // Collapse trailing 6th week if all 7 days belong to next month
  if (days[35].getMonth() !== anchor.getMonth()) {
    return days.slice(0, 35);
  }
  return days;
}

function buildWeekDays(anchor: Date): Date[] {
  const start = getMondayStart(anchor);
  return Array.from({ length: 7 }, (_, idx) => addDays(start, idx));
}

const WEEK_SLOT_HOURS = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22] as const;

function isMovableStatus(status: string): boolean {
  return status !== "completed" && status !== "running" && status !== "cancelled";
}

function statusMeta(status: string, isEn: boolean): { label: string; colorVar: string } {
  switch (status) {
    case "draft":
      return { label: isEn ? "Draft" : "草稿", colorVar: "var(--muted)" };
    case "pending":
      return { label: isEn ? "Scheduled" : "待发", colorVar: "var(--accent)" };
    case "waiting_quota_window":
      return { label: isEn ? "Queued" : "错峰中", colorVar: "var(--accent-ink)" };
    case "running":
      return { label: isEn ? "Publishing" : "发布中", colorVar: "var(--accent)" };
    case "paused_human_action":
      return { label: isEn ? "Needs Action" : "待处理", colorVar: "var(--amber)" };
    case "completed":
      return { label: isEn ? "Published" : "已发", colorVar: "var(--success)" };
    case "failed":
      return { label: isEn ? "Failed" : "失败", colorVar: "var(--danger)" };
    case "cancelled":
      return { label: isEn ? "Cancelled" : "已取消", colorVar: "var(--muted)" };
    default:
      return { label: status, colorVar: "var(--muted)" };
  }
}

function toLocalDateTimeInputValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${formatDateKey(d)}T${formatTimeHM(d)}`;
}

function buildNextSmartSlotIso(baseDate?: Date, hourOverride?: number): string {
  const now = new Date();
  const target = baseDate
    ? new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), hourOverride ?? 10, 0, 0, 0)
    : new Date(now.getTime() + 60 * 60_000);
  if (target.getTime() <= now.getTime() + 5 * 60_000) {
    const bumped = new Date(now.getTime() + 30 * 60_000);
    bumped.setSeconds(0, 0);
    if (baseDate && formatDateKey(baseDate) === formatDateKey(now)) {
      return bumped.toISOString();
    }
  }
  return target.toISOString();
}

export default function WorkspaceCalendar({
  jobs,
  groups,
  isEn: isEnProp,
  loading = false,
  onReschedule,
  onToggleMode,
  onEditJob,
  onCancelJob,
  onRefresh,
  onCreateForDate,
}: WorkspaceCalendarProps) {
  const isEn = isEnProp ?? !getLocale().toLowerCase().startsWith("zh");

  const [view, setView] = useState<CalendarViewMode>("month");
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [platformFilter, setPlatformFilter] = useState("all");
  const [groupFilter, setGroupFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("active");
  const [showFestivals, setShowFestivals] = useState(true);
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 767px)").matches : false,
  );
  const [mobileSelectedDateKey, setMobileSelectedDateKey] = useState(() => formatDateKey(new Date()));

  // Optimistic DnD reschedule map (jobId -> optimistic ISO string)
  const [optimisticTimes, setOptimisticTimes] = useState<Record<string, string>>({});
  const [draggingJobId, setDraggingJobId] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  // Quick inspector <dialog> state
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [dialogScheduleInput, setDialogScheduleInput] = useState("");
  const [dialogBusy, setDialogBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const detailDialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef(false);

  // Sync narrow viewport media query for automatic Day Agenda collapse
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 767px)");
    const onChange = (event: MediaQueryListEvent) => setIsNarrow(event.matches);
    setIsNarrow(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Reconcile optimistic overrides once parent jobs reflect the updated time
  useEffect(() => {
    setOptimisticTimes((prev) => {
      const entries = Object.entries(prev);
      if (entries.length === 0) return prev;
      let changed = false;
      const next: Record<string, string> = {};
      for (const [id, iso] of entries) {
        const match = jobs.find((job) => job.id === id);
        if (!match || match.scheduledAt === iso) {
          changed = true;
        } else {
          next[id] = iso;
        }
      }
      return changed ? next : prev;
    });
  }, [jobs]);

  const effectiveJobs = useMemo(
    () =>
      jobs.map((job) => {
        const override = optimisticTimes[job.id];
        return override ? { ...job, scheduledAt: override } : job;
      }),
    [jobs, optimisticTimes],
  );

  const uniquePlatforms = useMemo(() => [...new Set(jobs.map((job) => job.platform).filter(Boolean))].sort(), [jobs]);

  const filteredJobs = useMemo(() => {
    return effectiveJobs.filter((job) => {
      if (platformFilter !== "all" && job.platform !== platformFilter) return false;
      if (groupFilter !== "all" && (job.groupId ?? "") !== groupFilter) return false;
      if (statusFilter === "active" && job.status === "cancelled") return false;
      if (statusFilter === "draft" && job.status !== "draft") return false;
      if (
        statusFilter === "scheduled" &&
        job.status !== "pending" &&
        job.status !== "waiting_quota_window" &&
        job.status !== "running"
      ) {
        return false;
      }
      if (statusFilter === "completed" && job.status !== "completed") return false;
      if (statusFilter === "attention" && job.status !== "paused_human_action" && job.status !== "failed") {
        return false;
      }
      return true;
    });
  }, [effectiveJobs, platformFilter, groupFilter, statusFilter]);

  const activeJob = useMemo(
    () => (activeJobId ? (effectiveJobs.find((job) => job.id === activeJobId) ?? null) : null),
    [activeJobId, effectiveJobs],
  );

  // Open / close native <dialog> via showModal() + light-dismiss fallback when closedby is unsupported
  useEffect(() => {
    const dialog = detailDialogRef.current;
    if (!dialog) return;
    if (activeJob) {
      setDialogScheduleInput(toLocalDateTimeInputValue(activeJob.scheduledAt));
      setConfirmCancel(false);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [activeJob]);

  useEffect(() => {
    const dialog = detailDialogRef.current;
    if (!dialog || typeof HTMLDialogElement === "undefined") return;
    if ("closedBy" in HTMLDialogElement.prototype) return;

    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    const onPointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = isOutside(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && isOutside(event)) {
        dialog.close();
      }
      pressedOutsideRef.current = false;
    };
    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, []);

  const visibleDays = useMemo(
    () => (view === "month" ? buildMonthGridDays(anchorDate) : buildWeekDays(anchorDate)),
    [view, anchorDate],
  );

  // Merge festivals for all years intersecting the current calendar view
  const festivalMap = useMemo(() => {
    if (!showFestivals) return new Map<string, CalendarFestival[]>();
    const years = new Set(visibleDays.map((d) => d.getFullYear()));
    const combined = new Map<string, CalendarFestival[]>();
    for (const year of years) {
      const perYear = getCleanRoomFestivalsForYear(year, isEn);
      for (const [key, list] of perYear.entries()) {
        combined.set(key, list);
      }
    }
    return combined;
  }, [showFestivals, visibleDays, isEn]);

  const jobsByDateKey = useMemo(() => {
    const map = new Map<string, CalendarJob[]>();
    for (const job of filteredJobs) {
      const d = new Date(job.scheduledAt);
      if (Number.isNaN(d.getTime())) continue;
      const key = formatDateKey(d);
      const list = map.get(key) ?? [];
      list.push(job);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
    }
    return map;
  }, [filteredJobs]);

  const todayKey = formatDateKey(new Date());

  const weekdayLabels = isEn
    ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    : ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

  const rangeHeading = useMemo(() => {
    if (view === "month") {
      return isEn
        ? anchorDate.toLocaleDateString("en-US", { year: "numeric", month: "long" })
        : `${anchorDate.getFullYear()} 年 ${anchorDate.getMonth() + 1} 月`;
    }
    const start = visibleDays[0];
    const end = visibleDays[visibleDays.length - 1];
    if (isEn) {
      return `${start.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${end.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
    }
    return `${start.getMonth() + 1}月${start.getDate()}日 – ${end.getMonth() + 1}月${end.getDate()}日（${end.getFullYear()}年）`;
  }, [view, anchorDate, visibleDays, isEn]);

  const navigate = (delta: -1 | 1) => {
    setFeedback(null);
    setAnchorDate((prev) =>
      view === "month" ? new Date(prev.getFullYear(), prev.getMonth() + delta, 1) : addDays(prev, delta * 7),
    );
  };

  const jumpToday = () => {
    setFeedback(null);
    const now = new Date();
    setAnchorDate(now);
    setMobileSelectedDateKey(formatDateKey(now));
  };

  const performOptimisticReschedule = useCallback(
    async (job: CalendarJob, targetDate: Date, keepTime: boolean) => {
      if (!isMovableStatus(job.status)) {
        setFeedback({
          kind: "error",
          text: isEn
            ? "Published, running, or cancelled posts cannot be rescheduled."
            : "已发布、发布中或已取消的任务不支持调整时间。",
        });
        return;
      }

      if (targetDate.getTime() < Date.now() - 60_000) {
        const message = isEn
          ? "Cannot move a post to a past time. Choose today later or a future date."
          : "不能把内容拖到过去的时间，请选择今天稍后或未来的日期。";
        setFeedback({ kind: "error", text: message });
        setLiveAnnouncement(message);
        return;
      }

      const newIso = targetDate.toISOString();
      if (newIso === job.scheduledAt) return;

      setFeedback(null);
      setOptimisticTimes((prev) => ({ ...prev, [job.id]: newIso }));

      try {
        await onReschedule(job.id, newIso, keepTime);
        const okText = isEn
          ? `Moved "${job.title || getPlatformDisplayLabel(job.platform, true)}" to ${formatDateKey(targetDate)} ${formatTimeHM(targetDate)}.`
          : `已将「${job.title || getPlatformDisplayLabel(job.platform, false)}」调整到 ${formatDateKey(targetDate)} ${formatTimeHM(targetDate)}。`;
        setFeedback({ kind: "info", text: okText });
        setLiveAnnouncement(okText);
      } catch (cause) {
        // Roll back optimistic move cleanly
        setOptimisticTimes((prev) => {
          const copy = { ...prev };
          delete copy[job.id];
          return copy;
        });
        const detail = cause instanceof Error && cause.message ? cause.message : "";
        const errText = isEn
          ? `Could not reschedule and reverted to original time.${detail ? ` (${detail})` : ""}`
          : `调整时间失败，已自动恢复原排期。${detail ? `（${detail}）` : ""}`;
        setFeedback({ kind: "error", text: errText });
        setLiveAnnouncement(errText);
      }
    },
    [isEn, onReschedule],
  );

  const handleDragStart = (event: DragEvent, job: CalendarJob) => {
    if (!isMovableStatus(job.status)) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData("text/plain", job.id);
    event.dataTransfer.effectAllowed = "move";
    setDraggingJobId(job.id);
  };

  const handleDragEnd = () => {
    setDraggingJobId(null);
    setDropTargetKey(null);
  };

  const handleMonthCellDrop = (event: DragEvent, day: Date) => {
    event.preventDefault();
    setDropTargetKey(null);
    const jobId = event.dataTransfer.getData("text/plain") || draggingJobId;
    setDraggingJobId(null);
    if (!jobId) return;
    const job = effectiveJobs.find((item) => item.id === jobId);
    if (!job) return;

    const orig = new Date(job.scheduledAt);
    const hours = Number.isNaN(orig.getTime()) ? 10 : orig.getHours();
    const minutes = Number.isNaN(orig.getTime()) ? 0 : orig.getMinutes();
    const target = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, 0, 0);
    void performOptimisticReschedule(job, target, true);
  };

  const handleWeekSlotDrop = (event: DragEvent, day: Date, slotHour: number) => {
    event.preventDefault();
    setDropTargetKey(null);
    const jobId = event.dataTransfer.getData("text/plain") || draggingJobId;
    setDraggingJobId(null);
    if (!jobId) return;
    const job = effectiveJobs.find((item) => item.id === jobId);
    if (!job) return;

    const target = new Date(day.getFullYear(), day.getMonth(), day.getDate(), slotHour, 0, 0, 0);
    void performOptimisticReschedule(job, target, false);
  };

  const handleDialogRescheduleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeJob || !dialogScheduleInput) return;
    const target = new Date(dialogScheduleInput);
    if (Number.isNaN(target.getTime())) return;
    setDialogBusy(true);
    try {
      await performOptimisticReschedule(activeJob, target, false);
      setActiveJobId(null);
    } finally {
      setDialogBusy(false);
    }
  };

  const handleDialogToggleMode = async () => {
    if (!activeJob) return;
    setDialogBusy(true);
    try {
      const nextMode: "draft" | "schedule" = activeJob.status === "draft" ? "schedule" : "draft";
      await onToggleMode(activeJob.id, nextMode);
      setFeedback({
        kind: "info",
        text: isEn
          ? nextMode === "draft"
            ? "Moved post back to draft."
            : "Activated post for scheduled publishing."
          : nextMode === "draft"
            ? "已转为草稿，到点不会自动发出。"
            : "已开启定时排期，到点自动发布。",
      });
      setActiveJobId(null);
    } catch (cause) {
      setFeedback({
        kind: "error",
        text:
          cause instanceof Error && cause.message
            ? cause.message
            : isEn
              ? "Failed to switch draft/schedule mode."
              : "切换草稿与排期状态失败，请稍后重试。",
      });
    } finally {
      setDialogBusy(false);
    }
  };

  const handleDialogCancelJob = async () => {
    if (!activeJob) return;
    if (!confirmCancel) {
      setConfirmCancel(true);
      return;
    }
    setDialogBusy(true);
    try {
      await onCancelJob(activeJob.id);
      setActiveJobId(null);
      setFeedback({
        kind: "info",
        text: isEn ? "Scheduled post cancelled." : "已取消该条排期任务。",
      });
    } catch (cause) {
      setFeedback({
        kind: "error",
        text:
          cause instanceof Error && cause.message
            ? cause.message
            : isEn
              ? "Could not cancel post."
              : "取消排期失败，请稍后重试。",
      });
    } finally {
      setDialogBusy(false);
      setConfirmCancel(false);
    }
  };

  const renderJobCard = (job: CalendarJob, compact = false) => {
    const timeText = formatTimeHM(new Date(job.scheduledAt));
    const platformLabel = getPlatformDisplayLabel(job.platform, isEn);
    const meta = statusMeta(job.status, isEn);
    const movable = isMovableStatus(job.status);

    return (
      <div
        key={job.id}
        draggable={movable}
        onDragStart={(event) => handleDragStart(event, job)}
        onDragEnd={handleDragEnd}
        data-calendar-job={job.id}
        data-job-status={job.status}
        style={{
          border: "1px solid var(--line)",
          borderLeft: `3px solid ${meta.colorVar}`,
          borderRadius: 6,
          background: "var(--paper)",
          opacity: draggingJobId === job.id ? 0.55 : 1,
          transition: "border-color 0.15s ease",
          minWidth: 0,
        }}>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            setActiveJobId(job.id);
          }}
          aria-label={`${timeText} ${platformLabel} ${job.title || ""} (${meta.label})`}
          style={{
            width: "100%",
            display: "flex",
            flexDirection: "column",
            gap: 2,
            padding: compact ? "4px 6px" : "6px 8px",
            border: 0,
            background: "transparent",
            textAlign: "left",
            cursor: movable ? "grab" : "pointer",
            color: "var(--ink)",
            minWidth: 0,
          }}>
          <span
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 4,
              fontSize: 11,
              color: "var(--muted)",
              width: "100%",
            }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4, minWidth: 0 }}>
              {movable && <GripVertical size={11} aria-hidden="true" style={{ flex: "none", opacity: 0.65 }} />}
              <Clock size={10} aria-hidden="true" style={{ flex: "none" }} />
              <strong>{timeText}</strong>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {platformLabel}
              </span>
            </span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 600,
                color: meta.colorVar,
                whiteSpace: "nowrap",
                flex: "none",
              }}>
              {meta.label}
            </span>
          </span>
          <span
            style={{
              fontSize: 12,
              fontWeight: 550,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              width: "100%",
              color: "var(--ink)",
            }}>
            {job.title || (isEn ? "(Untitled post)" : "（未填写标题）")}
          </span>
        </button>
      </div>
    );
  };

  // Mobile narrow-width agenda days (current week around anchor)
  const mobileStripDays = useMemo(() => buildWeekDays(anchorDate), [anchorDate]);
  const mobileAgendaJobs = jobsByDateKey.get(mobileSelectedDateKey) ?? [];
  const mobileAgendaFestivals = festivalMap.get(mobileSelectedDateKey) ?? [];

  return (
    <section className="pp-calendar" data-view="calendar" aria-labelledby="pp-calendar-heading">
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      {/* Header with single prominent primary CTA */}
      <div className="pp-heading" style={{ flexWrap: "wrap", gap: 14, marginBottom: 14 }}>
        <div style={{ minWidth: 0 }}>
          <h1 id="pp-calendar-heading" style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
            <CalendarIcon size={20} aria-hidden="true" style={{ color: "var(--accent)" }} />
            <span>{isEn ? "Publishing Calendar" : "可视化发布日历"}</span>
          </h1>
          <p style={{ marginTop: 4 }}>
            {isEn
              ? "Drag scheduled cards to reschedule, click any blank date to create, or click a card to switch between draft and schedule."
              : "拖拽卡片即可改期，点空白日期直接新建排期，点卡片可快速编辑或切换草稿与定时。"}
          </p>
        </div>

        <button
          type="button"
          className="pp-primary"
          data-action="calendar-create-new"
          onClick={() => onCreateForDate(buildNextSmartSlotIso())}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "9px 15px",
            borderRadius: "var(--radius-sm)",
            fontWeight: 600,
            fontSize: 13,
            cursor: "pointer",
          }}>
          <Plus size={15} aria-hidden="true" />
          <span>{isEn ? "New Scheduled Post" : "新建排期"}</span>
        </button>
      </div>

      {/* Navigation + View Switch + Filters */}
      <div className="pp-panel" style={{ padding: "12px 14px", marginBottom: 14 }}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            paddingBottom: 10,
            borderBottom: "1px solid var(--line)",
          }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              data-action="calendar-today"
              onClick={jumpToday}
              style={{
                padding: "6px 11px",
                borderRadius: 7,
                border: "1px solid var(--line-strong)",
                background: "var(--paper)",
                color: "var(--ink)",
                fontSize: 12,
                fontWeight: 600,
                cursor: "pointer",
              }}>
              {isEn ? "Today" : "今天"}
            </button>
            <button
              type="button"
              data-action="calendar-prev"
              aria-label={isEn ? "Previous period" : "上一周期"}
              onClick={() => navigate(-1)}
              style={{
                padding: "6px 8px",
                borderRadius: 7,
                border: "1px solid var(--line)",
                background: "var(--paper)",
                color: "var(--ink)",
                cursor: "pointer",
              }}>
              <ChevronLeft size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-action="calendar-next"
              aria-label={isEn ? "Next period" : "下一周期"}
              onClick={() => navigate(1)}
              style={{
                padding: "6px 8px",
                borderRadius: 7,
                border: "1px solid var(--line)",
                background: "var(--paper)",
                color: "var(--ink)",
                cursor: "pointer",
              }}>
              <ChevronRight size={15} aria-hidden="true" />
            </button>
            <strong style={{ fontSize: 15, color: "var(--ink)", marginLeft: 4 }}>{rangeHeading}</strong>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {!isNarrow && (
              <fieldset className="pp-modes" style={{ margin: 0 }} aria-label={isEn ? "Calendar view" : "日历视图"}>
                <button
                  type="button"
                  data-action="calendar-view-month"
                  aria-pressed={view === "month"}
                  onClick={() => setView("month")}>
                  {isEn ? "Month" : "月视图"}
                </button>
                <button
                  type="button"
                  data-action="calendar-view-week"
                  aria-pressed={view === "week"}
                  onClick={() => setView("week")}>
                  {isEn ? "Week (2h)" : "周视图（2小时槽）"}
                </button>
              </fieldset>
            )}

            <button
              type="button"
              data-action="calendar-refresh"
              disabled={loading}
              onClick={() => void onRefresh()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "6px 10px",
                borderRadius: 7,
                border: "1px solid var(--line)",
                background: "var(--paper)",
                color: "var(--ink)",
                fontSize: 12,
                cursor: "pointer",
              }}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>{loading ? (isEn ? "Refreshing…" : "刷新中…") : isEn ? "Refresh" : "刷新"}</span>
            </button>
          </div>
        </div>

        {/* Native <search> filter toolbar */}
        <search
          aria-label={isEn ? "Filter calendar posts" : "筛选日历内容"}
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 10,
            paddingTop: 10,
          }}>
          <select
            data-field="calendar-platform-filter"
            aria-label={isEn ? "Filter by channel" : "按平台筛选"}
            value={platformFilter}
            onChange={(event) => setPlatformFilter(event.target.value)}
            style={{
              border: "1px solid var(--line)",
              borderRadius: 7,
              padding: "6px 8px",
              background: "var(--paper)",
              color: "var(--ink)",
              fontSize: 13,
            }}>
            <option value="all">{isEn ? "All Channels" : "全部平台"}</option>
            {uniquePlatforms.map((plat) => (
              <option key={plat} value={plat}>
                {getPlatformDisplayLabel(plat, isEn)}
              </option>
            ))}
          </select>

          <select
            data-field="calendar-group-filter"
            aria-label={isEn ? "Filter by brand group" : "按品牌分组筛选"}
            value={groupFilter}
            onChange={(event) => setGroupFilter(event.target.value)}
            style={{
              border: "1px solid var(--line)",
              borderRadius: 7,
              padding: "6px 8px",
              background: "var(--paper)",
              color: "var(--ink)",
              fontSize: 13,
            }}>
            <option value="all">{isEn ? "All Brand Groups" : "全部品牌分组"}</option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>

          <select
            data-field="calendar-status-filter"
            aria-label={isEn ? "Filter by status" : "按状态筛选"}
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            style={{
              border: "1px solid var(--line)",
              borderRadius: 7,
              padding: "6px 8px",
              background: "var(--paper)",
              color: "var(--ink)",
              fontSize: 13,
            }}>
            <option value="active">{isEn ? "All Active" : "全部有效任务"}</option>
            <option value="scheduled">{isEn ? "Scheduled / Queued" : "待发与排队中"}</option>
            <option value="draft">{isEn ? "Drafts Only" : "仅草稿"}</option>
            <option value="completed">{isEn ? "Published" : "已发布"}</option>
            <option value="attention">{isEn ? "Needs Action" : "需人工处理"}</option>
          </select>

          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              color: "var(--ink)",
              marginLeft: "auto",
              cursor: "pointer",
            }}>
            <input
              type="checkbox"
              data-field="calendar-toggle-festivals"
              checked={showFestivals}
              onChange={(event) => setShowFestivals(event.target.checked)}
              style={{ accentColor: "var(--accent)" }}
            />
            <Sparkles size={13} aria-hidden="true" style={{ color: "var(--amber)" }} />
            <span>{isEn ? "Marketing dates & solar terms" : "显示营销节点与节气"}</span>
          </label>
        </search>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          className={feedback.kind === "error" ? "pp-error" : "pp-notice"}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            marginBottom: 12,
          }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            {feedback.kind === "error" ? (
              <AlertCircle size={15} aria-hidden="true" />
            ) : (
              <CheckCircle2 size={15} aria-hidden="true" style={{ color: "var(--success)" }} />
            )}
            <span>{feedback.text}</span>
          </span>
          <button
            type="button"
            aria-label={isEn ? "Dismiss message" : "关闭提示"}
            onClick={() => setFeedback(null)}
            style={{ border: 0, background: "transparent", cursor: "pointer", color: "inherit", margin: 0 }}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Narrow-Width Day Agenda Collapse (< 768px) */}
      {isNarrow ? (
        <div className="pp-panel" data-calendar-layout="mobile-agenda" style={{ padding: 12 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
              gap: 4,
              marginBottom: 12,
            }}>
            {mobileStripDays.map((day, idx) => {
              const key = formatDateKey(day);
              const count = (jobsByDateKey.get(key) ?? []).length;
              const selected = key === mobileSelectedDateKey;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMobileSelectedDateKey(key)}
                  aria-pressed={selected}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 2,
                    padding: "7px 2px",
                    borderRadius: 8,
                    border: `1px solid ${selected ? "var(--accent)" : "var(--line)"}`,
                    background: selected ? "var(--accent-soft)" : "var(--paper)",
                    color: selected ? "var(--accent-ink)" : "var(--ink)",
                    fontSize: 11,
                    cursor: "pointer",
                  }}>
                  <span>{weekdayLabels[idx]}</span>
                  <strong style={{ fontSize: 13 }}>{day.getDate()}</strong>
                  <span style={{ fontSize: 10, color: count > 0 ? "var(--accent)" : "var(--muted)" }}>
                    {count > 0 ? `${count}` : "·"}
                  </span>
                </button>
              );
            })}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              marginBottom: 10,
            }}>
            <strong style={{ fontSize: 14, color: "var(--ink)" }}>{mobileSelectedDateKey}</strong>
            <button
              type="button"
              onClick={() => {
                const [y, m, d] = mobileSelectedDateKey.split("-").map(Number);
                onCreateForDate(buildNextSmartSlotIso(new Date(y, m - 1, d)));
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "5px 10px",
                borderRadius: 6,
                border: "1px solid var(--line-strong)",
                background: "var(--paper)",
                color: "var(--ink)",
                fontSize: 12,
                cursor: "pointer",
              }}>
              <Plus size={13} aria-hidden="true" />
              <span>{isEn ? "Add Post" : "这天新建"}</span>
            </button>
          </div>

          {mobileAgendaFestivals.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
              {mobileAgendaFestivals.map((fest) => (
                <span
                  key={fest.name}
                  style={{
                    fontSize: 11,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "color-mix(in oklch, var(--amber) 14%, var(--paper))",
                    color: "var(--amber)",
                    fontWeight: 600,
                  }}>
                  {fest.name}
                </span>
              ))}
            </div>
          )}

          {mobileAgendaJobs.length === 0 ? (
            <p className="pp-empty" style={{ margin: 0, padding: 20, fontSize: 13 }}>
              {isEn ? "No posts scheduled for this date yet." : "这一天还没有排期内容，点右上角可快速新建。"}
            </p>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>{mobileAgendaJobs.map((job) => renderJobCard(job))}</div>
          )}
        </div>
      ) : view === "month" ? (
        /* Desktop Month View — 7-column native CSS Grid */
        <div className="pp-panel" data-calendar-layout="month">
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
              borderBottom: "1px solid var(--line)",
              background: "var(--canvas)",
            }}>
            {weekdayLabels.map((label) => (
              <div
                key={label}
                style={{
                  padding: "9px 10px",
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--muted)",
                  textAlign: "center",
                }}>
                {label}
              </div>
            ))}
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
            }}>
            {visibleDays.map((day, idx) => {
              const key = formatDateKey(day);
              const isCurrentMonth = day.getMonth() === anchorDate.getMonth();
              const isToday = key === todayKey;
              const isPastDay = key < todayKey;
              const dayJobs = jobsByDateKey.get(key) ?? [];
              const dayFestivals = festivalMap.get(key) ?? [];
              const isDropActive = dropTargetKey === key;

              return (
                <div
                  key={key}
                  data-calendar-day={key}
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = isPastDay ? "none" : "move";
                    if (dropTargetKey !== key) setDropTargetKey(key);
                  }}
                  onDragLeave={() => {
                    if (dropTargetKey === key) setDropTargetKey(null);
                  }}
                  onDrop={(event) => handleMonthCellDrop(event, day)}
                  style={{
                    minHeight: 118,
                    padding: 7,
                    borderRight: (idx + 1) % 7 === 0 ? "0" : "1px solid var(--line)",
                    borderBottom: "1px solid var(--line)",
                    background: isDropActive
                      ? isPastDay
                        ? "color-mix(in oklch, var(--danger) 8%, var(--paper))"
                        : "var(--accent-soft)"
                      : isCurrentMonth
                        ? "var(--paper)"
                        : "var(--canvas)",
                    opacity: isCurrentMonth ? 1 : 0.62,
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                    minWidth: 0,
                  }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 4,
                    }}>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        minWidth: 24,
                        height: 24,
                        padding: "0 6px",
                        borderRadius: 999,
                        fontSize: 12,
                        fontWeight: isToday ? 700 : 550,
                        background: isToday ? "var(--accent)" : "transparent",
                        color: isToday ? "var(--paper)" : "var(--ink)",
                      }}>
                      {day.getDate()}
                    </span>

                    {!isPastDay && (
                      <button
                        type="button"
                        data-action={`create-date-${key}`}
                        aria-label={isEn ? `Create post for ${key}` : `在 ${key} 新建排期`}
                        onClick={() => onCreateForDate(buildNextSmartSlotIso(day))}
                        style={{
                          border: 0,
                          background: "transparent",
                          color: "var(--muted)",
                          padding: 3,
                          borderRadius: 5,
                          cursor: "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                        }}>
                        <Plus size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  {dayFestivals.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
                      {dayFestivals.slice(0, 2).map((fest) => (
                        <span
                          key={fest.name}
                          style={{
                            fontSize: 10,
                            padding: "1px 6px",
                            borderRadius: 999,
                            background:
                              fest.kind === "solar_term"
                                ? "color-mix(in oklch, var(--success) 13%, var(--paper))"
                                : "color-mix(in oklch, var(--amber) 14%, var(--paper))",
                            color: fest.kind === "solar_term" ? "var(--success)" : "var(--amber)",
                            fontWeight: 600,
                            maxWidth: "100%",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}>
                          {fest.name}
                        </span>
                      ))}
                    </div>
                  )}

                  <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                    {dayJobs.map((job) => renderJobCard(job, true))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* Desktop Week View — 2-Hour Slots (00:00–22:00 × 7 days) */
        <div className="pp-panel" data-calendar-layout="week" style={{ overflowX: "auto" }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "66px repeat(7, minmax(110px, 1fr))",
              borderBottom: "1px solid var(--line)",
              background: "var(--canvas)",
            }}>
            <div style={{ padding: "10px 6px", fontSize: 11, color: "var(--muted)", textAlign: "center" }}>
              {isEn ? "Time" : "时段"}
            </div>
            {visibleDays.map((day, idx) => {
              const key = formatDateKey(day);
              const isToday = key === todayKey;
              const fests = festivalMap.get(key) ?? [];
              return (
                <div
                  key={key}
                  style={{
                    padding: "8px 6px",
                    borderLeft: "1px solid var(--line)",
                    textAlign: "center",
                    background: isToday ? "var(--accent-soft)" : "transparent",
                  }}>
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>{weekdayLabels[idx]}</div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: isToday ? "var(--accent-ink)" : "var(--ink)" }}>
                    {day.getMonth() + 1}/{day.getDate()}
                  </div>
                  {fests[0] && (
                    <div
                      style={{
                        fontSize: 10,
                        color: "var(--amber)",
                        fontWeight: 600,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}>
                      {fests[0].name}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {WEEK_SLOT_HOURS.map((slotHour) => {
            const slotLabel = `${String(slotHour).padStart(2, "0")}:00`;
            return (
              <div
                key={slotHour}
                style={{
                  display: "grid",
                  gridTemplateColumns: "66px repeat(7, minmax(110px, 1fr))",
                  borderBottom: "1px solid var(--line)",
                }}>
                <div
                  style={{
                    padding: "8px 6px",
                    fontSize: 11,
                    color: "var(--muted)",
                    textAlign: "center",
                    background: "var(--canvas)",
                  }}>
                  {slotLabel}
                </div>

                {visibleDays.map((day) => {
                  const dayKey = formatDateKey(day);
                  const slotKey = `${dayKey}T${slotLabel}`;
                  const slotEndDate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), slotHour + 2, 0, 0, 0);
                  const isPastSlot = slotEndDate.getTime() < Date.now();
                  const isDropActive = dropTargetKey === slotKey;

                  const slotJobs = (jobsByDateKey.get(dayKey) ?? []).filter((job) => {
                    const h = new Date(job.scheduledAt).getHours();
                    return Math.floor(h / 2) * 2 === slotHour;
                  });

                  return (
                    <div
                      key={slotKey}
                      data-week-slot={slotKey}
                      onDragOver={(event) => {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = isPastSlot ? "none" : "move";
                        if (dropTargetKey !== slotKey) setDropTargetKey(slotKey);
                      }}
                      onDragLeave={() => {
                        if (dropTargetKey === slotKey) setDropTargetKey(null);
                      }}
                      onDrop={(event) => handleWeekSlotDrop(event, day, slotHour)}
                      style={{
                        minHeight: 62,
                        padding: 5,
                        borderLeft: "1px solid var(--line)",
                        background: isDropActive
                          ? isPastSlot
                            ? "color-mix(in oklch, var(--danger) 8%, var(--paper))"
                            : "var(--accent-soft)"
                          : "var(--paper)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                        minWidth: 0,
                      }}>
                      {slotJobs.map((job) => renderJobCard(job, true))}
                      {slotJobs.length === 0 && !isPastSlot && (
                        <button
                          type="button"
                          aria-label={
                            isEn ? `Schedule for ${dayKey} ${slotLabel}` : `在 ${dayKey} ${slotLabel} 新建排期`
                          }
                          onClick={() => onCreateForDate(buildNextSmartSlotIso(day, slotHour))}
                          style={{
                            flex: 1,
                            minHeight: 38,
                            border: 0,
                            background: "transparent",
                            color: "transparent",
                            cursor: "pointer",
                            borderRadius: 5,
                          }}>
                          +
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {/* Native <dialog> Quick Job Inspector & Reschedule Modal */}
      <dialog
        ref={detailDialogRef}
        className="pp-dialog"
        data-dialog="calendar-job-detail"
        aria-labelledby="pp-cal-job-dialog-title"
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={() => {
          if (detailDialogRef.current) detailDialogRef.current.returnValue = "";
          setActiveJobId(null);
          setConfirmCancel(false);
        }}>
        {activeJob && (
          <div>
            <div className="pp-dialog-head">
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <PlatformLogo id={activeJob.platform} name={getPlatformDisplayLabel(activeJob.platform, isEn)} />
                <div style={{ minWidth: 0 }}>
                  <h2 id="pp-cal-job-dialog-title" style={{ overflowWrap: "anywhere" }}>
                    {activeJob.title || (isEn ? "(Untitled post)" : "（未填写标题）")}
                  </h2>
                  <p>
                    {getPlatformDisplayLabel(activeJob.platform, isEn)}
                    {activeJob.accountName ? ` · ${activeJob.accountName}` : ""} ·{" "}
                    {statusMeta(activeJob.status, isEn).label}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label={isEn ? "Close dialog" : "关闭弹窗"}
                onClick={() => detailDialogRef.current?.close()}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="pp-dialog-body" style={{ display: "grid", gap: 14 }}>
              {activeJob.content && (
                <p
                  style={{
                    margin: 0,
                    fontSize: 13,
                    color: "var(--ink)",
                    background: "var(--canvas)",
                    border: "1px solid var(--line)",
                    borderRadius: 8,
                    padding: "10px 12px",
                    whiteSpace: "pre-wrap",
                    maxHeight: 150,
                    overflow: "auto",
                  }}>
                  {activeJob.content}
                </p>
              )}

              {(activeJob.humanActionReason || activeJob.lastError) && (
                <p className="pp-error" style={{ margin: 0 }}>
                  {activeJob.humanActionReason || activeJob.lastError}
                </p>
              )}

              {isMovableStatus(activeJob.status) && (
                <form
                  onSubmit={(event) => void handleDialogRescheduleSubmit(event)}
                  style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 10 }}>
                  <label className="pp-field" style={{ flex: "1 1 220px" }}>
                    <span>{isEn ? "Scheduled Date & Time" : "排期时间"}</span>
                    <input
                      type="datetime-local"
                      data-field="calendar-dialog-time"
                      value={dialogScheduleInput}
                      onChange={(event) => setDialogScheduleInput(event.target.value)}
                      style={{
                        marginTop: 5,
                        padding: "7px 10px",
                        border: "1px solid var(--line)",
                        borderRadius: 7,
                        background: "var(--paper)",
                        fontSize: 14,
                      }}
                    />
                  </label>
                  <button
                    type="submit"
                    className="pp-primary"
                    disabled={dialogBusy || !dialogScheduleInput}
                    style={{
                      padding: "8px 14px",
                      borderRadius: 7,
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}>
                    {isEn ? "Update Time" : "保存新时间"}
                  </button>
                </form>
              )}
            </div>

            <div className="pp-dialog-foot" style={{ flexWrap: "wrap", gap: 8 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button
                  type="button"
                  data-action="calendar-job-edit"
                  disabled={dialogBusy}
                  onClick={() => {
                    const target = activeJob;
                    detailDialogRef.current?.close();
                    onEditJob(target);
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "7px 12px",
                    borderRadius: 7,
                    border: "1px solid var(--line-strong)",
                    background: "var(--paper)",
                    color: "var(--ink)",
                    cursor: "pointer",
                  }}>
                  <FileEdit size={13} aria-hidden="true" />
                  <span>{isEn ? "Edit Content" : "编辑内容"}</span>
                </button>

                {isMovableStatus(activeJob.status) && (
                  <button
                    type="button"
                    data-action="calendar-job-toggle-mode"
                    disabled={dialogBusy}
                    onClick={() => void handleDialogToggleMode()}
                    style={{
                      padding: "7px 12px",
                      borderRadius: 7,
                      border: "1px solid var(--line-strong)",
                      background: "var(--paper)",
                      color: "var(--ink)",
                      cursor: "pointer",
                    }}>
                    {activeJob.status === "draft"
                      ? isEn
                        ? "Switch to Scheduled"
                        : "转为定时排期"
                      : isEn
                        ? "Move to Draft"
                        : "转为草稿"}
                  </button>
                )}
              </div>

              {isMovableStatus(activeJob.status) && (
                <button
                  type="button"
                  className="pp-danger"
                  data-action="calendar-job-cancel"
                  disabled={dialogBusy}
                  onClick={() => void handleDialogCancelJob()}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "7px 12px",
                    borderRadius: 7,
                    cursor: "pointer",
                  }}>
                  <Trash2 size={13} aria-hidden="true" />
                  <span>
                    {confirmCancel
                      ? isEn
                        ? "Click again to confirm cancel"
                        : "再次点击确认取消"
                      : isEn
                        ? "Cancel Schedule"
                        : "取消排期"}
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
      </dialog>
    </section>
  );
}
