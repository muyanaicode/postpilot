// Clean-Room Creator Marketing Calendar, 2-Hour-Slot Calendar View Builder,
// and Time-Series Performance Analytics Store (3h read cache TTL, 1h refresh cooldown,
// in-flight Promise dedup) persisted atomically in <POSTPILOT_HOME>/analytics-snapshots.json (0600).
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { resolvePlatformSettingsKey } from "./platform-settings.js";

export const ANALYTICS_CACHE_TTL_MS = 3 * 60 * 60 * 1000;
export const ANALYTICS_REFRESH_COOLDOWN_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ACCOUNT_SNAPSHOTS = 5000;
const MAX_WORK_SNAPSHOTS = 10000;

export type MarketingFestivalCategory =
  | "solar_term"
  | "cn_traditional"
  | "cn_commerce"
  | "global_holiday"
  | "creator_day";
export type MarketingFestivalRegion = "cn" | "global";

export interface MarketingFestival {
  date: string; // YYYY-MM-DD
  key: string;
  nameZh: string;
  nameEn: string;
  category: MarketingFestivalCategory;
  region: MarketingFestivalRegion;
  contentHintZh: string;
  contentHintEn: string;
}

export interface CalendarJobInput {
  id: string;
  title: string;
  platform: string;
  status: string;
  contentType?: string;
  scheduledAt?: string;
  scheduledAtMs?: number;
  createdAt?: string;
  completedAt?: string;
  groupId?: string;
  accountId?: string;
  accountName?: string;
  profileId?: string;
  resultUrl?: string;
  seriesId?: string;
}

export interface CalendarJobItem extends CalendarJobInput {
  platformKey: string;
  localDate: string;
  localTime: string;
  slotHour: number; // 0, 2, 4, ..., 22
  effectiveTimestampMs: number;
}

export interface CalendarStatusCounts {
  total: number;
  draft: number;
  scheduled: number;
  running: number;
  completed: number;
  paused: number;
  failed: number;
  cancelled: number;
}

export interface CalendarDayBucket {
  date: string;
  weekday: number; // 0 = Sun .. 6 = Sat
  isWeekend: boolean;
  jobs: CalendarJobItem[];
  festivals: MarketingFestival[];
  counts: CalendarStatusCounts;
}

export interface CalendarWeekSlot {
  slotHour: number; // 0, 2, 4, ..., 22
  slotLabel: string; // "00:00" .. "22:00"
  byDate: Record<string, CalendarJobItem[]>;
  totalJobs: number;
}

export interface BuildCalendarViewOptions {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  view: "month" | "week";
  groupId?: string;
  platform?: string;
  timezoneOffsetMinutes?: number;
}

export interface CalendarViewResult {
  view: "month" | "week";
  startDate: string;
  endDate: string;
  timezoneOffsetMinutes: number;
  days: CalendarDayBucket[];
  weekSlots: CalendarWeekSlot[];
  festivals: MarketingFestival[];
  summary: {
    totalDays: number;
    busyDays: number;
    totalJobs: number;
    byStatus: CalendarStatusCounts;
    byPlatform: Record<string, number>;
  };
}

export type MetricsSnapshotSource = "official_api" | "browser" | "manual";

export interface AccountMetricsSnapshot {
  id: string;
  accountKey: string;
  platform: string;
  accountId?: string;
  accountName?: string;
  groupId?: string;
  capturedAt: string;
  capturedAtMs: number;
  source: MetricsSnapshotSource;
  followers: number;
  following?: number;
  totalWorks?: number;
  totalViews?: number;
  totalLikes?: number;
  totalComments?: number;
  totalShares?: number;
  extra?: Record<string, number | string>;
}

export interface WorkMetricsSnapshot {
  id: string;
  workId: string;
  jobId?: string;
  accountKey: string;
  platform: string;
  groupId?: string;
  title?: string;
  url?: string;
  capturedAt: string;
  capturedAtMs: number;
  source: MetricsSnapshotSource;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  favorites?: number;
  clickCount?: number;
  engagementRate?: number;
  extra?: Record<string, number | string>;
}

interface PersistedAnalyticsState {
  schema: "postpilot.analytics-snapshots/v1";
  updatedAt: string;
  accountSnapshots: AccountMetricsSnapshot[];
  workSnapshots: WorkMetricsSnapshot[];
  refreshLog: Record<string, number>;
}

export interface RecordAccountSnapshotInput {
  accountKey: string;
  platform: string;
  accountId?: string;
  accountName?: string;
  groupId?: string;
  source?: MetricsSnapshotSource;
  followers: number;
  following?: number;
  totalWorks?: number;
  totalViews?: number;
  totalLikes?: number;
  totalComments?: number;
  totalShares?: number;
  extra?: Record<string, number | string>;
  capturedAtMs?: number;
}

export interface RecordWorkSnapshotInput {
  workId: string;
  jobId?: string;
  accountKey: string;
  platform: string;
  groupId?: string;
  title?: string;
  url?: string;
  source?: MetricsSnapshotSource;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  favorites?: number;
  clickCount?: number;
  extra?: Record<string, number | string>;
  capturedAtMs?: number;
}

export interface RefreshCooldownStatus {
  accountKey: string;
  canRefresh: boolean;
  cooldownMs: number;
  lastRefreshedAt: string | null;
  nextAllowedAt: string | null;
  remainingSec: number;
}

export interface DedupedRefreshResult<T> {
  ok: boolean;
  key: string;
  deduped: boolean;
  skippedByCooldown: boolean;
  data?: T;
  refreshedAt?: string;
  cooldown: RefreshCooldownStatus;
  error?: string;
}

export interface AccountTrendPoint {
  capturedAt: string;
  followers: number;
  totalViews: number;
  totalLikes: number;
}

export interface AccountMetricsSummaryItem {
  accountKey: string;
  platform: string;
  accountId?: string;
  accountName?: string;
  groupId?: string;
  latest: AccountMetricsSnapshot;
  previous: AccountMetricsSnapshot | null;
  delta: {
    followers: number;
    totalWorks: number;
    totalViews: number;
    totalLikes: number;
    totalComments: number;
    totalShares: number;
  };
  trend: AccountTrendPoint[];
  cooldown: RefreshCooldownStatus;
}

export interface AccountMetricsSummaryResult {
  accounts: AccountMetricsSummaryItem[];
  totals: {
    accountCount: number;
    followers: number;
    followersDelta: number;
    totalViews: number;
    totalViewsDelta: number;
    totalLikes: number;
    totalLikesDelta: number;
  };
  cacheHit: boolean;
  cacheExpiresAt: string;
}

export interface WorkTrendPoint {
  capturedAt: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
}

export interface WorkMetricsSummaryItem {
  workId: string;
  jobId?: string;
  accountKey: string;
  platform: string;
  groupId?: string;
  title?: string;
  url?: string;
  latest: WorkMetricsSnapshot;
  previous: WorkMetricsSnapshot | null;
  delta: {
    views: number;
    likes: number;
    comments: number;
    shares: number;
    favorites: number;
  };
  trend: WorkTrendPoint[];
}

export interface WorkMetricsSummaryResult {
  works: WorkMetricsSummaryItem[];
  totals: {
    workCount: number;
    views: number;
    viewsDelta: number;
    likes: number;
    likesDelta: number;
    comments: number;
    commentsDelta: number;
    shares: number;
    sharesDelta: number;
    avgEngagementRate: number;
  };
  cacheHit: boolean;
  cacheExpiresAt: string;
}

// ---------- Mathematical 24 Solar Terms (Astronomical Ecliptic Longitude) ----------

interface SolarTermDef {
  deg: number;
  key: string;
  nameZh: string;
  nameEn: string;
  approxMonth: number; // 1..12
  approxDay: number;
}

const SOLAR_TERMS: readonly SolarTermDef[] = [
  { deg: 285, key: "xiaohan", nameZh: "小寒", nameEn: "Minor Cold", approxMonth: 1, approxDay: 6 },
  { deg: 300, key: "dahan", nameZh: "大寒", nameEn: "Major Cold", approxMonth: 1, approxDay: 20 },
  { deg: 315, key: "lichun", nameZh: "立春", nameEn: "Start of Spring", approxMonth: 2, approxDay: 4 },
  { deg: 330, key: "yushui", nameZh: "雨水", nameEn: "Rain Water", approxMonth: 2, approxDay: 19 },
  { deg: 345, key: "jingzhe", nameZh: "惊蛰", nameEn: "Awakening of Insects", approxMonth: 3, approxDay: 6 },
  { deg: 0, key: "chunfen", nameZh: "春分", nameEn: "Spring Equinox", approxMonth: 3, approxDay: 21 },
  { deg: 15, key: "qingming", nameZh: "清明", nameEn: "Qingming", approxMonth: 4, approxDay: 5 },
  { deg: 30, key: "guyu", nameZh: "谷雨", nameEn: "Grain Rain", approxMonth: 4, approxDay: 20 },
  { deg: 45, key: "lixia", nameZh: "立夏", nameEn: "Start of Summer", approxMonth: 5, approxDay: 5 },
  { deg: 60, key: "xiaoman", nameZh: "小满", nameEn: "Grain Buds", approxMonth: 5, approxDay: 21 },
  { deg: 75, key: "mangzhong", nameZh: "芒种", nameEn: "Grain in Ear", approxMonth: 6, approxDay: 6 },
  { deg: 90, key: "xiazhi", nameZh: "夏至", nameEn: "Summer Solstice", approxMonth: 6, approxDay: 21 },
  { deg: 105, key: "xiaoshu", nameZh: "小暑", nameEn: "Minor Heat", approxMonth: 7, approxDay: 7 },
  { deg: 120, key: "dashu", nameZh: "大暑", nameEn: "Major Heat", approxMonth: 7, approxDay: 23 },
  { deg: 135, key: "liqiu", nameZh: "立秋", nameEn: "Start of Autumn", approxMonth: 8, approxDay: 7 },
  { deg: 150, key: "chushu", nameZh: "处暑", nameEn: "End of Heat", approxMonth: 8, approxDay: 23 },
  { deg: 165, key: "bailu", nameZh: "白露", nameEn: "White Dew", approxMonth: 9, approxDay: 8 },
  { deg: 180, key: "qiufen", nameZh: "秋分", nameEn: "Autumn Equinox", approxMonth: 9, approxDay: 23 },
  { deg: 195, key: "hanlu", nameZh: "寒露", nameEn: "Cold Dew", approxMonth: 10, approxDay: 8 },
  { deg: 210, key: "shuangjiang", nameZh: "霜降", nameEn: "Frost's Descent", approxMonth: 10, approxDay: 23 },
  { deg: 225, key: "lidong", nameZh: "立冬", nameEn: "Start of Winter", approxMonth: 11, approxDay: 7 },
  { deg: 240, key: "xiaoxue", nameZh: "小雪", nameEn: "Minor Snow", approxMonth: 11, approxDay: 22 },
  { deg: 255, key: "daxue", nameZh: "大雪", nameEn: "Major Snow", approxMonth: 12, approxDay: 7 },
  { deg: 270, key: "dongzhi", nameZh: "冬至", nameEn: "Winter Solstice", approxMonth: 12, approxDay: 22 },
];

const DEG2RAD = Math.PI / 180;

function unixMsToJd(ms: number): number {
  return ms / DAY_MS + 2440587.5;
}

function jdToUnixMs(jd: number): number {
  return (jd - 2440587.5) * DAY_MS;
}

// Low-precision astronomical formula for apparent solar ecliptic longitude (accurate to ~0.01 deg / ~15 min)
function solarApparentLongitudeDeg(jd: number): number {
  const t = (jd - 2451545.0) / 36525.0;
  const l0 = (280.46646 + 36000.76983 * t + 0.0003032 * t * t) % 360;
  const m = 357.52911 + 35999.05029 * t - 0.0001537 * t * t;
  const mRad = m * DEG2RAD;
  const c =
    (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(mRad) +
    (0.019993 - 0.000101 * t) * Math.sin(2 * mRad) +
    0.000289 * Math.sin(3 * mRad);
  const trueLong = l0 + c;
  const omega = (125.04 - 1934.136 * t) * DEG2RAD;
  const apparent = trueLong - 0.00569 - 0.00478 * Math.sin(omega);
  return ((apparent % 360) + 360) % 360;
}

function signedAngleDiffDeg(targetDeg: number, currentDeg: number): number {
  let diff = (targetDeg - currentDeg) % 360;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return diff;
}

function computeSolarTermDateCst(year: number, def: SolarTermDef): string {
  // Initial estimate at UTC noon of approximate date
  let jd = unixMsToJd(Date.UTC(year, def.approxMonth - 1, def.approxDay, 12, 0, 0));
  for (let i = 0; i < 8; i += 1) {
    const lon = solarApparentLongitudeDeg(jd);
    const diff = signedAngleDiffDeg(def.deg, lon);
    // Sun moves ~0.985647 deg/day along the ecliptic
    jd += diff / 0.985647;
    if (Math.abs(diff) < 1e-5) break;
  }
  // Convert to UTC+8 (China Standard Time) date string
  const cstMs = jdToUnixMs(jd) + 8 * 60 * 60 * 1000;
  const d = new Date(cstMs);
  return formatYmdUtc(d);
}

function formatYmdUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function nthWeekdayOfMonth(year: number, month1Based: number, weekday: number, nth: number): string {
  const first = new Date(Date.UTC(year, month1Based - 1, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return formatYmdUtc(new Date(Date.UTC(year, month1Based - 1, day)));
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const ms = parseYmdUtcMs(ymd);
  return formatYmdUtc(new Date(ms + deltaDays * DAY_MS));
}

function parseYmdUtcMs(ymd: string): number {
  const m = String(ymd || "")
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`INVALID_DATE_FORMAT: Expected YYYY-MM-DD (got "${ymd}").`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

// Curated 2025–2027 Chinese traditional lunar-calendar dates (standard astronomical dates, original creator hints)
const CURATED_CN_LUNAR_DATES: Record<
  number,
  Array<{ date: string; key: string; nameZh: string; nameEn: string; hintZh: string; hintEn: string }>
> = {
  2025: [
    {
      date: "2025-01-28",
      key: "cn_new_year_eve",
      nameZh: "除夕",
      nameEn: "Lunar New Year's Eve",
      hintZh: "年度盘点与团圆祝福图文",
      hintEn: "Year-in-review and warm greeting post",
    },
    {
      date: "2025-01-29",
      key: "spring_festival",
      nameZh: "春节",
      nameEn: "Spring Festival",
      hintZh: "新年开篇愿景与全年计划",
      hintEn: "New year goals and fresh-start kickoff",
    },
    {
      date: "2025-02-12",
      key: "lantern_festival",
      nameZh: "元宵节",
      nameEn: "Lantern Festival",
      hintZh: "趣味猜谜或开工干货合集",
      hintEn: "Interactive Q&A or back-to-work guide",
    },
    {
      date: "2025-05-31",
      key: "dragon_boat",
      nameZh: "端午节",
      nameEn: "Dragon Boat Festival",
      hintZh: "假期轻阅读清单与实用工具推荐",
      hintEn: "Holiday reading list and useful tool picks",
    },
    {
      date: "2025-08-29",
      key: "qixi",
      nameZh: "七夕节",
      nameEn: "Qixi Festival",
      hintZh: "情感故事、好物灵感与互动话题",
      hintEn: "Storytelling, gift ideas, and engagement prompt",
    },
    {
      date: "2025-10-06",
      key: "mid_autumn",
      nameZh: "中秋节",
      nameEn: "Mid-Autumn Festival",
      hintZh: "金秋复盘、感谢读者与温暖金句",
      hintEn: "Autumn reflection and audience appreciation",
    },
    {
      date: "2025-10-29",
      key: "double_ninth",
      nameZh: "重阳节",
      nameEn: "Double Ninth Festival",
      hintZh: "长期主义、健康生活与温情话题",
      hintEn: "Long-term thinking and well-being theme",
    },
  ],
  2026: [
    {
      date: "2026-02-16",
      key: "cn_new_year_eve",
      nameZh: "除夕",
      nameEn: "Lunar New Year's Eve",
      hintZh: "年度盘点与团圆祝福图文",
      hintEn: "Year-in-review and warm greeting post",
    },
    {
      date: "2026-02-17",
      key: "spring_festival",
      nameZh: "春节",
      nameEn: "Spring Festival",
      hintZh: "新年开篇愿景与全年计划",
      hintEn: "New year goals and fresh-start kickoff",
    },
    {
      date: "2026-03-03",
      key: "lantern_festival",
      nameZh: "元宵节",
      nameEn: "Lantern Festival",
      hintZh: "趣味猜谜或开工干货合集",
      hintEn: "Interactive Q&A or back-to-work guide",
    },
    {
      date: "2026-06-19",
      key: "dragon_boat",
      nameZh: "端午节",
      nameEn: "Dragon Boat Festival",
      hintZh: "假期轻阅读清单与实用工具推荐",
      hintEn: "Holiday reading list and useful tool picks",
    },
    {
      date: "2026-08-19",
      key: "qixi",
      nameZh: "七夕节",
      nameEn: "Qixi Festival",
      hintZh: "情感故事、好物灵感与互动话题",
      hintEn: "Storytelling, gift ideas, and engagement prompt",
    },
    {
      date: "2026-09-25",
      key: "mid_autumn",
      nameZh: "中秋节",
      nameEn: "Mid-Autumn Festival",
      hintZh: "金秋复盘、感谢读者与温暖金句",
      hintEn: "Autumn reflection and audience appreciation",
    },
    {
      date: "2026-10-18",
      key: "double_ninth",
      nameZh: "重阳节",
      nameEn: "Double Ninth Festival",
      hintZh: "长期主义、健康生活与温情话题",
      hintEn: "Long-term thinking and well-being theme",
    },
  ],
  2027: [
    {
      date: "2027-02-05",
      key: "cn_new_year_eve",
      nameZh: "除夕",
      nameEn: "Lunar New Year's Eve",
      hintZh: "年度盘点与团圆祝福图文",
      hintEn: "Year-in-review and warm greeting post",
    },
    {
      date: "2027-02-06",
      key: "spring_festival",
      nameZh: "春节",
      nameEn: "Spring Festival",
      hintZh: "新年开篇愿景与全年计划",
      hintEn: "New year goals and fresh-start kickoff",
    },
    {
      date: "2027-02-20",
      key: "lantern_festival",
      nameZh: "元宵节",
      nameEn: "Lantern Festival",
      hintZh: "趣味猜谜或开工干货合集",
      hintEn: "Interactive Q&A or back-to-work guide",
    },
    {
      date: "2027-06-09",
      key: "dragon_boat",
      nameZh: "端午节",
      nameEn: "Dragon Boat Festival",
      hintZh: "假期轻阅读清单与实用工具推荐",
      hintEn: "Holiday reading list and useful tool picks",
    },
    {
      date: "2027-08-08",
      key: "qixi",
      nameZh: "七夕节",
      nameEn: "Qixi Festival",
      hintZh: "情感故事、好物灵感与互动话题",
      hintEn: "Storytelling, gift ideas, and engagement prompt",
    },
    {
      date: "2027-09-15",
      key: "mid_autumn",
      nameZh: "中秋节",
      nameEn: "Mid-Autumn Festival",
      hintZh: "金秋复盘、感谢读者与温暖金句",
      hintEn: "Autumn reflection and audience appreciation",
    },
    {
      date: "2027-10-08",
      key: "double_ninth",
      nameZh: "重阳节",
      nameEn: "Double Ninth Festival",
      hintZh: "长期主义、健康生活与温情话题",
      hintEn: "Long-term thinking and well-being theme",
    },
  ],
};

interface FixedHolidayDef {
  mmdd: string;
  key: string;
  nameZh: string;
  nameEn: string;
  category: MarketingFestivalCategory;
  region: MarketingFestivalRegion;
  hintZh: string;
  hintEn: string;
}

const FIXED_MARKETING_DATES: readonly FixedHolidayDef[] = [
  {
    mmdd: "01-01",
    key: "new_years_day",
    nameZh: "元旦",
    nameEn: "New Year's Day",
    category: "global_holiday",
    region: "global",
    hintZh: "新年旗帜、年度趋势与工具箱盘点",
    hintEn: "Annual trend predictions and toolkit roundup",
  },
  {
    mmdd: "02-14",
    key: "valentines_day",
    nameZh: "情人节",
    nameEn: "Valentine's Day",
    category: "global_holiday",
    region: "global",
    hintZh: "好物清单、品牌故事与情感共鸣",
    hintEn: "Gift guide, brand story, and warm engagement",
  },
  {
    mmdd: "03-08",
    key: "womens_day",
    nameZh: "妇女节",
    nameEn: "International Women's Day",
    category: "global_holiday",
    region: "global",
    hintZh: "女性创作者与职场成长专题",
    hintEn: "Spotlight stories and career growth insights",
  },
  {
    mmdd: "03-15",
    key: "consumer_rights_day",
    nameZh: "315消费者权益日",
    nameEn: "Consumer Rights Day",
    category: "cn_commerce",
    region: "cn",
    hintZh: "避坑指南、透明评测与信任背书",
    hintEn: "Buyer-beware checklist and transparent review",
  },
  {
    mmdd: "04-01",
    key: "april_fools",
    nameZh: "愚人节",
    nameEn: "April Fools' Day",
    category: "global_holiday",
    region: "global",
    hintZh: "轻松反转创意或行业梗图互动",
    hintEn: "Playful industry meme or lighthearted twist",
  },
  {
    mmdd: "04-22",
    key: "earth_day",
    nameZh: "世界地球日",
    nameEn: "Earth Day",
    category: "global_holiday",
    region: "global",
    hintZh: "绿色效率、极简工作流与可持续理念",
    hintEn: "Sustainable habits and lean workflows",
  },
  {
    mmdd: "05-01",
    key: "labor_day",
    nameZh: "劳动节",
    nameEn: "Labor Day",
    category: "global_holiday",
    region: "global",
    hintZh: "效率神器、假期充电清单与工作流复盘",
    hintEn: "Productivity toolkit and holiday reading list",
  },
  {
    mmdd: "05-04",
    key: "youth_day",
    nameZh: "青年节",
    nameEn: "Youth Day",
    category: "cn_traditional",
    region: "cn",
    hintZh: "成长故事、自学路线与实战经验",
    hintEn: "Growth lessons and self-taught roadmaps",
  },
  {
    mmdd: "05-20",
    key: "520_day",
    nameZh: "520表白日",
    nameEn: "520 Day",
    category: "cn_commerce",
    region: "cn",
    hintZh: "用户答谢、互动话题与精选推荐",
    hintEn: "Community thank-you and curated picks",
  },
  {
    mmdd: "06-01",
    key: "childrens_day",
    nameZh: "儿童节",
    nameEn: "Children's Day",
    category: "global_holiday",
    region: "global",
    hintZh: "保持好奇心、趣味科普与创意回顾",
    hintEn: "Curiosity-driven explainers and creative recaps",
  },
  {
    mmdd: "06-18",
    key: "618_festival",
    nameZh: "618年中节点",
    nameEn: "618 Mid-Year Shopping Festival",
    category: "cn_commerce",
    region: "cn",
    hintZh: "年中选购攻略、实测对比与避坑清单",
    hintEn: "Mid-year comparison guide and hands-on checklist",
  },
  {
    mmdd: "09-10",
    key: "teachers_day",
    nameZh: "教师节",
    nameEn: "Teachers' Day",
    category: "cn_traditional",
    region: "cn",
    hintZh: "知识分享、入门教程与致谢导师",
    hintEn: "Beginner tutorial and mentor appreciation",
  },
  {
    mmdd: "10-01",
    key: "national_day",
    nameZh: "国庆节",
    nameEn: "National Day",
    category: "cn_traditional",
    region: "cn",
    hintZh: "长假合集、深度长文与提前排期",
    hintEn: "Holiday binge-read series and scheduled posts",
  },
  {
    mmdd: "10-24",
    key: "programmers_day",
    nameZh: "程序员节",
    nameEn: "Programmers' Day",
    category: "creator_day",
    region: "cn",
    hintZh: "开源项目、工程复盘与开发者工具分享",
    hintEn: "Open-source release, engineering postmortem, dev tools",
  },
  {
    mmdd: "10-31",
    key: "halloween",
    nameZh: "万圣节",
    nameEn: "Halloween",
    category: "global_holiday",
    region: "global",
    hintZh: "线上踩坑「惊魂夜」复盘与创意视觉",
    hintEn: "Horror-story postmortem or playful visual theme",
  },
  {
    mmdd: "11-11",
    key: "singles_day_1111",
    nameZh: "双11节点",
    nameEn: "Singles' Day (11.11)",
    category: "cn_commerce",
    region: "cn",
    hintZh: "年度口碑榜单、理性选购与深度横评",
    hintEn: "Annual buyer's guide and objective benchmark",
  },
  {
    mmdd: "12-12",
    key: "double_12",
    nameZh: "双12节点",
    nameEn: "Double 12",
    category: "cn_commerce",
    region: "cn",
    hintZh: "年底补齐工具栈与高性价比清单",
    hintEn: "Year-end stack checklist and value picks",
  },
  {
    mmdd: "12-25",
    key: "christmas",
    nameZh: "圣诞节",
    nameEn: "Christmas Day",
    category: "global_holiday",
    region: "global",
    hintZh: "海外受众节日问候与年度精选合集",
    hintEn: "Global holiday greeting and best-of roundup",
  },
  {
    mmdd: "12-31",
    key: "new_years_eve",
    nameZh: "跨年夜",
    nameEn: "New Year's Eve",
    category: "global_holiday",
    region: "global",
    hintZh: "全年数据复盘、经验教训与明年规划",
    hintEn: "Year-end metrics recap, lessons learned, next-year plan",
  },
];

function buildYearFestivals(year: number): MarketingFestival[] {
  const list: MarketingFestival[] = [];

  // 1. Mathematically computed 24 solar terms
  for (const term of SOLAR_TERMS) {
    const date = computeSolarTermDateCst(year, term);
    list.push({
      date,
      key: `solar_${term.key}`,
      nameZh: term.nameZh,
      nameEn: term.nameEn,
      category: "solar_term",
      region: "cn",
      contentHintZh: `${term.nameZh}节气海报、应季话题或轻互动问候`,
      contentHintEn: `${term.nameEn} seasonal visual card or timely reflection`,
    });
  }

  // 2. Fixed CN & Global creator dates
  for (const h of FIXED_MARKETING_DATES) {
    list.push({
      date: `${year}-${h.mmdd}`,
      key: h.key,
      nameZh: h.nameZh,
      nameEn: h.nameEn,
      category: h.category,
      region: h.region,
      contentHintZh: h.hintZh,
      contentHintEn: h.hintEn,
    });
  }

  // 3. Mathematically computed floating Global marketing holidays
  const mothersDay = nthWeekdayOfMonth(year, 5, 0, 2); // 2nd Sunday of May
  const fathersDay = nthWeekdayOfMonth(year, 6, 0, 3); // 3rd Sunday of June
  const thanksgiving = nthWeekdayOfMonth(year, 11, 4, 4); // 4th Thursday of Nov
  const blackFriday = shiftYmd(thanksgiving, 1);
  const cyberMonday = shiftYmd(thanksgiving, 4);

  list.push(
    {
      date: mothersDay,
      key: "mothers_day",
      nameZh: "母亲节",
      nameEn: "Mother's Day",
      category: "global_holiday",
      region: "global",
      contentHintZh: "温情故事与实用好礼灵感",
      contentHintEn: "Heartfelt storytelling and thoughtful gift picks",
    },
    {
      date: fathersDay,
      key: "fathers_day",
      nameZh: "父亲节",
      nameEn: "Father's Day",
      category: "global_holiday",
      region: "global",
      contentHintZh: "效率好物、家庭故事与互动提问",
      contentHintEn: "Practical gear guide and family story prompt",
    },
    {
      date: thanksgiving,
      key: "thanksgiving",
      nameZh: "感恩节",
      nameEn: "Thanksgiving",
      category: "global_holiday",
      region: "global",
      contentHintZh: "用户致谢信与社区里程碑回顾",
      contentHintEn: "Community gratitude note and milestone recap",
    },
    {
      date: blackFriday,
      key: "black_friday",
      nameZh: "黑色星期五",
      nameEn: "Black Friday",
      category: "global_holiday",
      region: "global",
      contentHintZh: "海外 SaaS/工具年度评测与实操清单",
      contentHintEn: "Tool stack roundup and hands-on buyer checklist",
    },
    {
      date: cyberMonday,
      key: "cyber_monday",
      nameZh: "网络星期一",
      nameEn: "Cyber Monday",
      category: "global_holiday",
      region: "global",
      contentHintZh: "数字产品与创作者工作流精选",
      contentHintEn: "Digital creator workflow and software picks",
    },
  );

  // 4. Curated 2025–2027 Chinese traditional lunar festivals
  const lunar = CURATED_CN_LUNAR_DATES[year] ?? [];
  for (const item of lunar) {
    list.push({
      date: item.date,
      key: item.key,
      nameZh: item.nameZh,
      nameEn: item.nameEn,
      category: "cn_traditional",
      region: "cn",
      contentHintZh: item.hintZh,
      contentHintEn: item.hintEn,
    });
  }

  return list;
}

export function getMarketingFestivals(startDate: string, endDate: string): MarketingFestival[] {
  const startMs = parseYmdUtcMs(startDate);
  const endMs = parseYmdUtcMs(endDate);
  if (endMs < startMs) return [];

  const startYear = new Date(startMs).getUTCFullYear();
  const endYear = new Date(endMs).getUTCFullYear();
  const all: MarketingFestival[] = [];
  for (let y = startYear; y <= endYear; y += 1) {
    all.push(...buildYearFestivals(y));
  }

  return all
    .filter((f) => f.date >= startDate && f.date <= endDate)
    .sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

// ---------- Calendar View Builder (Month & 2-Hour-Slot Week) ----------

function emptyCounts(): CalendarStatusCounts {
  return {
    total: 0,
    draft: 0,
    scheduled: 0,
    running: 0,
    completed: 0,
    paused: 0,
    failed: 0,
    cancelled: 0,
  };
}

function incrementStatusCount(counts: CalendarStatusCounts, status: string): void {
  counts.total += 1;
  switch (status) {
    case "draft":
      counts.draft += 1;
      break;
    case "pending":
    case "waiting_quota_window":
    case "scheduled":
      counts.scheduled += 1;
      break;
    case "running":
      counts.running += 1;
      break;
    case "completed":
    case "confirmed_published":
    case "confirmed_draft":
      counts.completed += 1;
      break;
    case "paused_human_action":
    case "needs_review":
      counts.paused += 1;
      break;
    case "failed":
      counts.failed += 1;
      break;
    case "cancelled":
      counts.cancelled += 1;
      break;
    default:
      counts.scheduled += 1;
      break;
  }
}

function resolveJobTimestampMs(job: CalendarJobInput): number | null {
  if (typeof job.scheduledAtMs === "number" && Number.isFinite(job.scheduledAtMs) && job.scheduledAtMs > 0) {
    return job.scheduledAtMs;
  }
  for (const candidate of [job.scheduledAt, job.completedAt, job.createdAt]) {
    if (candidate) {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

export function buildCalendarView(jobs: CalendarJobInput[], opts: BuildCalendarViewOptions): CalendarViewResult {
  const startMs = parseYmdUtcMs(opts.startDate);
  const endMs = parseYmdUtcMs(opts.endDate);
  if (endMs < startMs) {
    throw new Error(`INVALID_CALENDAR_RANGE: endDate (${opts.endDate}) must be >= startDate (${opts.startDate}).`);
  }
  const daySpan = Math.floor((endMs - startMs) / DAY_MS) + 1;
  if (daySpan > 366) {
    throw new Error("CALENDAR_RANGE_TOO_LARGE: Calendar view range cannot exceed 366 days.");
  }

  const timezoneOffsetMinutes =
    typeof opts.timezoneOffsetMinutes === "number" && Number.isFinite(opts.timezoneOffsetMinutes)
      ? Math.round(opts.timezoneOffsetMinutes)
      : -new Date().getTimezoneOffset();

  const festivals = getMarketingFestivals(opts.startDate, opts.endDate);
  const festivalsByDate = new Map<string, MarketingFestival[]>();
  for (const f of festivals) {
    const list = festivalsByDate.get(f.date) ?? [];
    list.push(f);
    festivalsByDate.set(f.date, list);
  }

  const days: CalendarDayBucket[] = [];
  const dayMap = new Map<string, CalendarDayBucket>();
  const orderedDates: string[] = [];

  for (let i = 0; i < daySpan; i += 1) {
    const d = new Date(startMs + i * DAY_MS);
    const dateKey = formatYmdUtc(d);
    const weekday = d.getUTCDay();
    const bucket: CalendarDayBucket = {
      date: dateKey,
      weekday,
      isWeekend: weekday === 0 || weekday === 6,
      jobs: [],
      festivals: festivalsByDate.get(dateKey) ?? [],
      counts: emptyCounts(),
    };
    days.push(bucket);
    dayMap.set(dateKey, bucket);
    orderedDates.push(dateKey);
  }

  const weekSlots: CalendarWeekSlot[] = [];
  const slotMap = new Map<number, CalendarWeekSlot>();
  for (let slotHour = 0; slotHour <= 22; slotHour += 2) {
    const byDate: Record<string, CalendarJobItem[]> = {};
    for (const dateKey of orderedDates) {
      byDate[dateKey] = [];
    }
    const slot: CalendarWeekSlot = {
      slotHour,
      slotLabel: `${String(slotHour).padStart(2, "0")}:00`,
      byDate,
      totalJobs: 0,
    };
    weekSlots.push(slot);
    slotMap.set(slotHour, slot);
  }

  const wantPlatformKey = opts.platform ? resolvePlatformSettingsKey(opts.platform) : null;
  const wantPlatformUpper = opts.platform ? opts.platform.trim().toUpperCase() : null;
  const summaryStatus = emptyCounts();
  const byPlatform: Record<string, number> = {};

  for (const job of jobs ?? []) {
    if (opts.groupId && job.groupId !== opts.groupId) continue;
    const jobPlatformKey = resolvePlatformSettingsKey(job.platform);
    if (wantPlatformUpper) {
      const upper = job.platform.trim().toUpperCase();
      if (upper !== wantPlatformUpper && jobPlatformKey !== wantPlatformKey) continue;
    }

    const ts = resolveJobTimestampMs(job);
    if (ts === null) continue;

    const shifted = new Date(ts + timezoneOffsetMinutes * 60_000);
    const localDate = formatYmdUtc(shifted);
    const bucket = dayMap.get(localDate);
    if (!bucket) continue;

    const hour = shifted.getUTCHours();
    const minute = shifted.getUTCMinutes();
    const slotHour = Math.floor(hour / 2) * 2;
    const localTime = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

    const item: CalendarJobItem = {
      ...job,
      platformKey: jobPlatformKey,
      localDate,
      localTime,
      slotHour,
      effectiveTimestampMs: ts,
    };

    bucket.jobs.push(item);
    incrementStatusCount(bucket.counts, job.status);
    incrementStatusCount(summaryStatus, job.status);
    byPlatform[job.platform] = (byPlatform[job.platform] ?? 0) + 1;

    const slot = slotMap.get(slotHour);
    if (slot) {
      slot.byDate[localDate].push(item);
      slot.totalJobs += 1;
    }
  }

  for (const day of days) {
    day.jobs.sort((a, b) => a.effectiveTimestampMs - b.effectiveTimestampMs);
  }
  for (const slot of weekSlots) {
    for (const dateKey of orderedDates) {
      slot.byDate[dateKey].sort((a, b) => a.effectiveTimestampMs - b.effectiveTimestampMs);
    }
  }

  const busyDays = days.filter((d) => d.jobs.length > 0).length;

  return {
    view: opts.view,
    startDate: opts.startDate,
    endDate: opts.endDate,
    timezoneOffsetMinutes,
    days,
    weekSlots,
    festivals,
    summary: {
      totalDays: days.length,
      busyDays,
      totalJobs: summaryStatus.total,
      byStatus: summaryStatus,
      byPlatform,
    },
  };
}

// ---------- Time-Series Performance Analytics Store ----------

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

const summaryReadCache = new Map<string, CacheEntry<unknown>>();
const inFlightRefreshes = new Map<string, Promise<DedupedRefreshResult<unknown>>>();

function resolvePostPilotHome(): string {
  return process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
}

export function getAnalyticsSnapshotsPath(): string {
  return join(resolvePostPilotHome(), "analytics-snapshots.json");
}

export function clearAnalyticsMemoryCache(): void {
  summaryReadCache.clear();
  inFlightRefreshes.clear();
}

function invalidateReadCacheForHome(homeDir: string): void {
  const prefix = `${homeDir}::`;
  for (const key of summaryReadCache.keys()) {
    if (key.startsWith(prefix)) summaryReadCache.delete(key);
  }
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

function createEmptyAnalyticsState(): PersistedAnalyticsState {
  return {
    schema: "postpilot.analytics-snapshots/v1",
    updatedAt: new Date().toISOString(),
    accountSnapshots: [],
    workSnapshots: [],
    refreshLog: {},
  };
}

function loadAnalyticsState(): PersistedAnalyticsState {
  const filePath = getAnalyticsSnapshotsPath();
  try {
    if (!existsSync(filePath)) return createEmptyAnalyticsState();
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedAnalyticsState>;
    return {
      schema: "postpilot.analytics-snapshots/v1",
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
      accountSnapshots: Array.isArray(raw.accountSnapshots) ? raw.accountSnapshots : [],
      workSnapshots: Array.isArray(raw.workSnapshots) ? raw.workSnapshots : [],
      refreshLog:
        raw.refreshLog && typeof raw.refreshLog === "object" && !Array.isArray(raw.refreshLog) ? raw.refreshLog : {},
    };
  } catch {
    return createEmptyAnalyticsState();
  }
}

function saveAnalyticsState(state: PersistedAnalyticsState): void {
  state.updatedAt = new Date().toISOString();
  writeJsonAtomic(getAnalyticsSnapshotsPath(), state);
  invalidateReadCacheForHome(resolvePostPilotHome());
}

function nonNegInt(val?: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return 0;
  return Math.max(0, Math.round(val));
}

export function getRefreshCooldownStatus(
  accountKey: string,
  opts?: { cooldownMs?: number; nowMs?: number },
): RefreshCooldownStatus {
  const cleanKey = String(accountKey || "").trim();
  const cooldownMs =
    typeof opts?.cooldownMs === "number" && Number.isFinite(opts.cooldownMs) && opts.cooldownMs >= 0
      ? opts.cooldownMs
      : ANALYTICS_REFRESH_COOLDOWN_MS;
  const nowMs = opts?.nowMs ?? Date.now();
  const state = loadAnalyticsState();
  const lastMs = state.refreshLog[cleanKey];

  if (typeof lastMs !== "number" || !Number.isFinite(lastMs)) {
    return {
      accountKey: cleanKey,
      canRefresh: true,
      cooldownMs,
      lastRefreshedAt: null,
      nextAllowedAt: null,
      remainingSec: 0,
    };
  }

  const nextAllowedMs = lastMs + cooldownMs;
  const remainingMs = Math.max(0, nextAllowedMs - nowMs);
  return {
    accountKey: cleanKey,
    canRefresh: remainingMs === 0,
    cooldownMs,
    lastRefreshedAt: new Date(lastMs).toISOString(),
    nextAllowedAt: remainingMs > 0 ? new Date(nextAllowedMs).toISOString() : null,
    remainingSec: Math.ceil(remainingMs / 1000),
  };
}

export async function runDedupedRefresh<T>(
  key: string,
  fetcher: () => Promise<T>,
  opts?: { force?: boolean; cooldownMs?: number; accountKey?: string; nowMs?: number },
): Promise<DedupedRefreshResult<T>> {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) {
    throw new Error("REFRESH_KEY_REQUIRED: key is required for runDedupedRefresh.");
  }
  const homeDir = resolvePostPilotHome();
  const flightKey = `${homeDir}::${cleanKey}`;
  const cooldownKey = String(opts?.accountKey || cleanKey).trim();

  const existing = inFlightRefreshes.get(flightKey);
  if (existing) {
    const shared = (await existing) as DedupedRefreshResult<T>;
    return { ...shared, deduped: true };
  }

  const nowMs = opts?.nowMs ?? Date.now();
  const cooldown = getRefreshCooldownStatus(cooldownKey, { cooldownMs: opts?.cooldownMs, nowMs });
  if (!opts?.force && !cooldown.canRefresh) {
    return {
      ok: false,
      key: cleanKey,
      deduped: false,
      skippedByCooldown: true,
      cooldown,
      error: `REFRESH_COOLDOWN_ACTIVE: Next refresh allowed in ${cooldown.remainingSec}s.`,
    };
  }

  const promise: Promise<DedupedRefreshResult<T>> = (async () => {
    try {
      const data = await fetcher();
      const finishedMs = opts?.nowMs ?? Date.now();
      const state = loadAnalyticsState();
      state.refreshLog[cooldownKey] = finishedMs;
      saveAnalyticsState(state);
      const updatedCooldown = getRefreshCooldownStatus(cooldownKey, {
        cooldownMs: opts?.cooldownMs,
        nowMs: finishedMs,
      });
      return {
        ok: true,
        key: cleanKey,
        deduped: false,
        skippedByCooldown: false,
        data,
        refreshedAt: new Date(finishedMs).toISOString(),
        cooldown: updatedCooldown,
      };
    } catch (err) {
      return {
        ok: false,
        key: cleanKey,
        deduped: false,
        skippedByCooldown: false,
        cooldown: getRefreshCooldownStatus(cooldownKey, { cooldownMs: opts?.cooldownMs }),
        error: err instanceof Error ? err.message : "refresh_failed",
      };
    } finally {
      inFlightRefreshes.delete(flightKey);
    }
  })();

  inFlightRefreshes.set(flightKey, promise as Promise<DedupedRefreshResult<unknown>>);
  return promise;
}

export function recordAccountSnapshot(input: RecordAccountSnapshotInput): AccountMetricsSnapshot {
  const accountKey = String(input.accountKey || "").trim();
  const platform = String(input.platform || "").trim();
  if (!accountKey || !platform) {
    throw new Error("ANALYTICS_INVALID_ACCOUNT_SNAPSHOT: accountKey and platform are required.");
  }
  const nowMs =
    typeof input.capturedAtMs === "number" && Number.isFinite(input.capturedAtMs) ? input.capturedAtMs : Date.now();
  const snap: AccountMetricsSnapshot = {
    id: makeId("asnap"),
    accountKey,
    platform,
    ...(input.accountId?.trim() ? { accountId: input.accountId.trim() } : {}),
    ...(input.accountName?.trim() ? { accountName: input.accountName.trim() } : {}),
    ...(input.groupId?.trim() ? { groupId: input.groupId.trim() } : {}),
    capturedAt: new Date(nowMs).toISOString(),
    capturedAtMs: nowMs,
    source: input.source ?? "manual",
    followers: nonNegInt(input.followers),
    ...(input.following !== undefined ? { following: nonNegInt(input.following) } : {}),
    ...(input.totalWorks !== undefined ? { totalWorks: nonNegInt(input.totalWorks) } : {}),
    ...(input.totalViews !== undefined ? { totalViews: nonNegInt(input.totalViews) } : {}),
    ...(input.totalLikes !== undefined ? { totalLikes: nonNegInt(input.totalLikes) } : {}),
    ...(input.totalComments !== undefined ? { totalComments: nonNegInt(input.totalComments) } : {}),
    ...(input.totalShares !== undefined ? { totalShares: nonNegInt(input.totalShares) } : {}),
    ...(input.extra ? { extra: { ...input.extra } } : {}),
  };

  const state = loadAnalyticsState();
  state.accountSnapshots.push(snap);
  if (state.accountSnapshots.length > MAX_ACCOUNT_SNAPSHOTS) {
    state.accountSnapshots = state.accountSnapshots.slice(-MAX_ACCOUNT_SNAPSHOTS);
  }
  saveAnalyticsState(state);
  return snap;
}

export function recordWorkSnapshot(input: RecordWorkSnapshotInput): WorkMetricsSnapshot {
  const workId = String(input.workId || "").trim();
  const accountKey = String(input.accountKey || "").trim();
  const platform = String(input.platform || "").trim();
  if (!workId || !accountKey || !platform) {
    throw new Error("ANALYTICS_INVALID_WORK_SNAPSHOT: workId, accountKey, and platform are required.");
  }
  const nowMs =
    typeof input.capturedAtMs === "number" && Number.isFinite(input.capturedAtMs) ? input.capturedAtMs : Date.now();
  const views = nonNegInt(input.views);
  const likes = nonNegInt(input.likes);
  const comments = nonNegInt(input.comments);
  const shares = nonNegInt(input.shares);
  const favorites = input.favorites !== undefined ? nonNegInt(input.favorites) : undefined;
  const interactions = likes + comments + shares + (favorites ?? 0);
  const engagementRate = views > 0 ? Number((interactions / views).toFixed(4)) : 0;

  const snap: WorkMetricsSnapshot = {
    id: makeId("wsnap"),
    workId,
    ...(input.jobId?.trim() ? { jobId: input.jobId.trim() } : {}),
    accountKey,
    platform,
    ...(input.groupId?.trim() ? { groupId: input.groupId.trim() } : {}),
    ...(input.title?.trim() ? { title: input.title.trim() } : {}),
    ...(input.url?.trim() ? { url: input.url.trim() } : {}),
    capturedAt: new Date(nowMs).toISOString(),
    capturedAtMs: nowMs,
    source: input.source ?? "manual",
    views,
    likes,
    comments,
    shares,
    ...(favorites !== undefined ? { favorites } : {}),
    ...(input.clickCount !== undefined ? { clickCount: nonNegInt(input.clickCount) } : {}),
    engagementRate,
    ...(input.extra ? { extra: { ...input.extra } } : {}),
  };

  const state = loadAnalyticsState();
  state.workSnapshots.push(snap);
  if (state.workSnapshots.length > MAX_WORK_SNAPSHOTS) {
    state.workSnapshots = state.workSnapshots.slice(-MAX_WORK_SNAPSHOTS);
  }
  saveAnalyticsState(state);
  return snap;
}

export function listAccountSnapshots(filter?: {
  accountKey?: string;
  platform?: string;
  groupId?: string;
  sinceMs?: number;
  limit?: number;
}): AccountMetricsSnapshot[] {
  const state = loadAnalyticsState();
  const wantPlatKey = filter?.platform ? resolvePlatformSettingsKey(filter.platform) : null;
  const wantPlatUpper = filter?.platform ? filter.platform.trim().toUpperCase() : null;

  const filtered = state.accountSnapshots
    .filter((s) => {
      if (filter?.accountKey && s.accountKey !== filter.accountKey) return false;
      if (filter?.groupId && s.groupId !== filter.groupId) return false;
      if (filter?.sinceMs !== undefined && s.capturedAtMs < filter.sinceMs) return false;
      if (wantPlatUpper) {
        if (s.platform.toUpperCase() !== wantPlatUpper && resolvePlatformSettingsKey(s.platform) !== wantPlatKey) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => b.capturedAtMs - a.capturedAtMs);

  return filter?.limit && filter.limit > 0 ? filtered.slice(0, filter.limit) : filtered;
}

export function listWorkSnapshots(filter?: {
  workId?: string;
  jobId?: string;
  accountKey?: string;
  platform?: string;
  groupId?: string;
  sinceMs?: number;
  limit?: number;
}): WorkMetricsSnapshot[] {
  const state = loadAnalyticsState();
  const wantPlatKey = filter?.platform ? resolvePlatformSettingsKey(filter.platform) : null;
  const wantPlatUpper = filter?.platform ? filter.platform.trim().toUpperCase() : null;

  const filtered = state.workSnapshots
    .filter((s) => {
      if (filter?.workId && s.workId !== filter.workId) return false;
      if (filter?.jobId && s.jobId !== filter.jobId) return false;
      if (filter?.accountKey && s.accountKey !== filter.accountKey) return false;
      if (filter?.groupId && s.groupId !== filter.groupId) return false;
      if (filter?.sinceMs !== undefined && s.capturedAtMs < filter.sinceMs) return false;
      if (wantPlatUpper) {
        if (s.platform.toUpperCase() !== wantPlatUpper && resolvePlatformSettingsKey(s.platform) !== wantPlatKey) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => b.capturedAtMs - a.capturedAtMs);

  return filter?.limit && filter.limit > 0 ? filtered.slice(0, filter.limit) : filtered;
}

export function getAccountMetricsSummary(opts?: {
  accountKey?: string;
  platform?: string;
  groupId?: string;
  days?: number;
  bypassCache?: boolean;
  nowMs?: number;
}): AccountMetricsSummaryResult {
  const nowMs = opts?.nowMs ?? Date.now();
  const homeDir = resolvePostPilotHome();
  const cacheKey = `${homeDir}::acct::${JSON.stringify({
    accountKey: opts?.accountKey ?? "",
    platform: opts?.platform ?? "",
    groupId: opts?.groupId ?? "",
    days: opts?.days ?? 30,
  })}`;

  if (!opts?.bypassCache) {
    const cached = summaryReadCache.get(cacheKey) as CacheEntry<AccountMetricsSummaryResult> | undefined;
    if (cached && cached.expiresAtMs > nowMs) {
      return {
        ...cached.value,
        cacheHit: true,
        cacheExpiresAt: new Date(cached.expiresAtMs).toISOString(),
      };
    }
  }

  const sinceMs = typeof opts?.days === "number" && opts.days > 0 ? nowMs - opts.days * DAY_MS : undefined;
  const snaps = listAccountSnapshots({
    accountKey: opts?.accountKey,
    platform: opts?.platform,
    groupId: opts?.groupId,
    sinceMs,
  });

  const grouped = new Map<string, AccountMetricsSnapshot[]>();
  for (const s of snaps) {
    const arr = grouped.get(s.accountKey) ?? [];
    arr.push(s);
    grouped.set(s.accountKey, arr);
  }

  const accounts: AccountMetricsSummaryItem[] = [];
  let followers = 0;
  let followersDelta = 0;
  let totalViews = 0;
  let totalViewsDelta = 0;
  let totalLikes = 0;
  let totalLikesDelta = 0;

  for (const [accountKey, list] of grouped.entries()) {
    const asc = [...list].sort((a, b) => a.capturedAtMs - b.capturedAtMs);
    const latest = asc[asc.length - 1];
    const previous = asc.length >= 2 ? asc[asc.length - 2] : null;
    const delta = {
      followers: previous ? latest.followers - previous.followers : 0,
      totalWorks: previous ? (latest.totalWorks ?? 0) - (previous.totalWorks ?? 0) : 0,
      totalViews: previous ? (latest.totalViews ?? 0) - (previous.totalViews ?? 0) : 0,
      totalLikes: previous ? (latest.totalLikes ?? 0) - (previous.totalLikes ?? 0) : 0,
      totalComments: previous ? (latest.totalComments ?? 0) - (previous.totalComments ?? 0) : 0,
      totalShares: previous ? (latest.totalShares ?? 0) - (previous.totalShares ?? 0) : 0,
    };

    followers += latest.followers;
    followersDelta += delta.followers;
    totalViews += latest.totalViews ?? 0;
    totalViewsDelta += delta.totalViews;
    totalLikes += latest.totalLikes ?? 0;
    totalLikesDelta += delta.totalLikes;

    accounts.push({
      accountKey,
      platform: latest.platform,
      ...(latest.accountId ? { accountId: latest.accountId } : {}),
      ...(latest.accountName ? { accountName: latest.accountName } : {}),
      ...(latest.groupId ? { groupId: latest.groupId } : {}),
      latest,
      previous,
      delta,
      trend: asc.slice(-30).map((p) => ({
        capturedAt: p.capturedAt,
        followers: p.followers,
        totalViews: p.totalViews ?? 0,
        totalLikes: p.totalLikes ?? 0,
      })),
      cooldown: getRefreshCooldownStatus(accountKey, { nowMs }),
    });
  }

  accounts.sort((a, b) => b.latest.followers - a.latest.followers);

  const expiresAtMs = nowMs + ANALYTICS_CACHE_TTL_MS;
  const result: AccountMetricsSummaryResult = {
    accounts,
    totals: {
      accountCount: accounts.length,
      followers,
      followersDelta,
      totalViews,
      totalViewsDelta,
      totalLikes,
      totalLikesDelta,
    },
    cacheHit: false,
    cacheExpiresAt: new Date(expiresAtMs).toISOString(),
  };

  summaryReadCache.set(cacheKey, { value: result, expiresAtMs });
  return result;
}

export function getWorkMetricsSummary(opts?: {
  workId?: string;
  jobId?: string;
  accountKey?: string;
  platform?: string;
  groupId?: string;
  days?: number;
  topLimit?: number;
  bypassCache?: boolean;
  nowMs?: number;
}): WorkMetricsSummaryResult {
  const nowMs = opts?.nowMs ?? Date.now();
  const homeDir = resolvePostPilotHome();
  const cacheKey = `${homeDir}::work::${JSON.stringify({
    workId: opts?.workId ?? "",
    jobId: opts?.jobId ?? "",
    accountKey: opts?.accountKey ?? "",
    platform: opts?.platform ?? "",
    groupId: opts?.groupId ?? "",
    days: opts?.days ?? 30,
    topLimit: opts?.topLimit ?? 0,
  })}`;

  if (!opts?.bypassCache) {
    const cached = summaryReadCache.get(cacheKey) as CacheEntry<WorkMetricsSummaryResult> | undefined;
    if (cached && cached.expiresAtMs > nowMs) {
      return {
        ...cached.value,
        cacheHit: true,
        cacheExpiresAt: new Date(cached.expiresAtMs).toISOString(),
      };
    }
  }

  const sinceMs = typeof opts?.days === "number" && opts.days > 0 ? nowMs - opts.days * DAY_MS : undefined;
  const snaps = listWorkSnapshots({
    workId: opts?.workId,
    jobId: opts?.jobId,
    accountKey: opts?.accountKey,
    platform: opts?.platform,
    groupId: opts?.groupId,
    sinceMs,
  });

  const grouped = new Map<string, WorkMetricsSnapshot[]>();
  for (const s of snaps) {
    const arr = grouped.get(s.workId) ?? [];
    arr.push(s);
    grouped.set(s.workId, arr);
  }

  let works: WorkMetricsSummaryItem[] = [];
  let views = 0;
  let viewsDelta = 0;
  let likes = 0;
  let likesDelta = 0;
  let comments = 0;
  let commentsDelta = 0;
  let shares = 0;
  let sharesDelta = 0;
  let rateSum = 0;

  for (const [workId, list] of grouped.entries()) {
    const asc = [...list].sort((a, b) => a.capturedAtMs - b.capturedAtMs);
    const latest = asc[asc.length - 1];
    const previous = asc.length >= 2 ? asc[asc.length - 2] : null;
    const delta = {
      views: previous ? latest.views - previous.views : 0,
      likes: previous ? latest.likes - previous.likes : 0,
      comments: previous ? latest.comments - previous.comments : 0,
      shares: previous ? latest.shares - previous.shares : 0,
      favorites: previous ? (latest.favorites ?? 0) - (previous.favorites ?? 0) : 0,
    };

    views += latest.views;
    viewsDelta += delta.views;
    likes += latest.likes;
    likesDelta += delta.likes;
    comments += latest.comments;
    commentsDelta += delta.comments;
    shares += latest.shares;
    sharesDelta += delta.shares;
    rateSum += latest.engagementRate ?? 0;

    works.push({
      workId,
      ...(latest.jobId ? { jobId: latest.jobId } : {}),
      accountKey: latest.accountKey,
      platform: latest.platform,
      ...(latest.groupId ? { groupId: latest.groupId } : {}),
      ...(latest.title ? { title: latest.title } : {}),
      ...(latest.url ? { url: latest.url } : {}),
      latest,
      previous,
      delta,
      trend: asc.slice(-30).map((p) => ({
        capturedAt: p.capturedAt,
        views: p.views,
        likes: p.likes,
        comments: p.comments,
        shares: p.shares,
      })),
    });
  }

  works.sort((a, b) => b.latest.views - a.latest.views || b.latest.likes - a.latest.likes);
  const workCount = works.length;
  const avgEngagementRate = workCount > 0 ? Number((rateSum / workCount).toFixed(4)) : 0;

  if (opts?.topLimit && opts.topLimit > 0) {
    works = works.slice(0, opts.topLimit);
  }

  const expiresAtMs = nowMs + ANALYTICS_CACHE_TTL_MS;
  const result: WorkMetricsSummaryResult = {
    works,
    totals: {
      workCount,
      views,
      viewsDelta,
      likes,
      likesDelta,
      comments,
      commentsDelta,
      shares,
      sharesDelta,
      avgEngagementRate,
    },
    cacheHit: false,
    cacheExpiresAt: new Date(expiresAtMs).toISOString(),
  };

  summaryReadCache.set(cacheKey, { value: result, expiresAtMs });
  return result;
}
