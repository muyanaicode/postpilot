// Single source of truth for per-platform optimal publish-time windows across Top-18 Core Channels (+ kuaishou).
// Zero external dependencies. Uses target audience timezone (CN: UTC+8, Global: EST/UTC-5) so domestic B2B posts
// never dump into 23:00 CST dead zones and US/global posts land cleanly during US morning/lunch peaks.
import { type CoreChannelId, resolveCoreChannelId } from "./top18-channels.js";

export type OptimalWindowTier = "prime" | "secondary";

export interface OptimalWindowSlot {
  readonly startHour: number;
  readonly startMinute: number;
  readonly endHour: number;
  readonly endMinute: number;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly tier: OptimalWindowTier;
}

export interface PlatformOptimalScheduleProfile {
  readonly channel: CoreChannelId | "kuaishou";
  readonly audienceTimezone: string;
  readonly tzOffsetMinutes: number; // +480 = UTC+8, -300 = EST (UTC-5)
  readonly weekdayWindows: readonly OptimalWindowSlot[];
  readonly weekendWindows: readonly OptimalWindowSlot[];
  readonly videoOverrideWindows?: readonly OptimalWindowSlot[];
  readonly articleOverrideWindows?: readonly OptimalWindowSlot[];
  readonly rationaleZh: string;
  readonly rationaleEn: string;
}

export interface NextOptimalWindowResult {
  channel: string;
  timestampMs: number;
  date: string;
  windowLabelZh: string;
  windowLabelEn: string;
  tier: OptimalWindowTier;
  audienceTimezone: string;
  tzOffsetMinutes: number;
  rationaleZh: string;
  rationaleEn: string;
  shiftedFromNowMinutes: number;
}

const slot = (
  startHour: number,
  startMinute: number,
  endHour: number,
  endMinute: number,
  labelZh: string,
  labelEn: string,
  tier: OptimalWindowTier = "prime",
): OptimalWindowSlot => ({
  startHour,
  startMinute,
  endHour,
  endMinute,
  labelZh,
  labelEn,
  tier,
});

const CN_TZ = "Asia/Shanghai";
const CN_OFFSET = 480;
const US_EAST_TZ = "America/New_York";
const US_EAST_OFFSET = -300;

export const OPTIMAL_SCHEDULE_MATRIX: readonly PlatformOptimalScheduleProfile[] = Object.freeze([
  {
    channel: "zhihu",
    audienceTimezone: CN_TZ,
    tzOffsetMinutes: CN_OFFSET,
    weekdayWindows: [
      slot(12, 5, 13, 0, "午休 B2B 深度阅读峰值", "Lunchtime B2B deep-read peak", "prime"),
      slot(20, 30, 22, 0, "晚间深度阅读峰值", "Evening deep-read peak", "prime"),
      slot(8, 30, 9, 30, "早间通勤阅读", "Morning commute read", "secondary"),
    ],
    weekendWindows: [
      slot(10, 30, 12, 0, "周末上午深度阅读", "Weekend morning deep read", "prime"),
      slot(20, 30, 22, 0, "周末晚间阅读峰值", "Weekend evening peak", "prime"),
    ],
    rationaleZh: "知乎长文/B2B 复盘在工作日午休与晚间 20:30 后完读率最高。",
    rationaleEn: "Zhihu B2B deep reads peak during lunch breaks and after 20:30 CST.",
  },
  {
    channel: "bilibili",
    audienceTimezone: CN_TZ,
    tzOffsetMinutes: CN_OFFSET,
    weekdayWindows: [
      slot(18, 15, 19, 30, "晚间下班黄金档", "Post-work evening peak", "prime"),
      slot(20, 30, 22, 0, "夜间长视频峰值", "Night long-form peak", "prime"),
      slot(12, 0, 13, 0, "午间次高峰", "Midday secondary peak", "secondary"),
    ],
    weekendWindows: [
      slot(11, 0, 12, 30, "周末午间黄金档", "Weekend midday peak", "prime"),
      slot(18, 0, 20, 30, "周末晚间黄金档", "Weekend evening peak", "prime"),
    ],
    rationaleZh: "B 站视频与专栏在下班 18:15 与夜间 20:30 并发互动最旺。",
    rationaleEn: "Bilibili videos and opus articles peak at 18:15 and 20:30 CST.",
  },
  {
    channel: "douyin",
    audienceTimezone: CN_TZ,
    tzOffsetMinutes: CN_OFFSET,
    weekdayWindows: [
      slot(12, 35, 13, 15, "午间错峰黄金档", "Midday staggered peak", "prime"),
      slot(18, 30, 21, 0, "晚间流量高峰", "Evening prime traffic", "prime"),
    ],
    weekendWindows: [
      slot(11, 30, 13, 0, "周末午间高峰", "Weekend lunch peak", "prime"),
      slot(19, 0, 21, 30, "周末晚间高峰", "Weekend evening peak", "prime"),
    ],
    rationaleZh: "抖音错峰午休 12:35 与晚间 18:30–21:00 完播及互动最佳。",
    rationaleEn: "Douyin peaks during midday lunch (12:35) and evening (18:30–21:00 CST).",
  },
  {
    channel: "rednote",
    audienceTimezone: CN_TZ,
    tzOffsetMinutes: CN_OFFSET,
    weekdayWindows: [
      slot(12, 0, 13, 30, "午休刷屏高峰", "Lunchtime browsing peak", "prime"),
      slot(20, 0, 22, 0, "晚间种草黄金档", "Evening discovery peak", "prime"),
      slot(8, 30, 9, 30, "早通勤浏览", "Morning commute browse", "secondary"),
    ],
    weekendWindows: [
      slot(10, 30, 12, 30, "周末上午种草", "Weekend morning peak", "prime"),
      slot(20, 0, 22, 0, "周末晚间黄金档", "Weekend evening peak", "prime"),
    ],
    rationaleZh: "小红书高点击与收藏集中在午休 12:00 与晚间 20:00–22:00。",
    rationaleEn: "RedNote saves and CTR peak around 12:00 and 20:00–22:00 CST.",
  },
  {
    channel: "weixinchannel",
    audienceTimezone: CN_TZ,
    tzOffsetMinutes: CN_OFFSET,
    weekdayWindows: [
      slot(12, 15, 13, 0, "午间老板刷屏档", "Midday founder browse peak", "prime"),
      slot(18, 0, 19, 30, "下班私域转发档", "After-work sharing peak", "prime"),
      slot(21, 0, 22, 0, "晚间深度档", "Late evening peak", "secondary"),
    ],
    weekendWindows: [
      slot(11, 0, 12, 30, "周末午间转发档", "Weekend midday peak", "prime"),
      slot(20, 0, 21, 30, "周末晚间黄金档", "Weekend evening peak", "prime"),
    ],
    rationaleZh: "视频号 B2B 老板人群活跃于午间 12:15 及下班 18:00 转发窗。",
    rationaleEn: "WeChat Channels founder audiences peak at 12:15 and 18:00 CST.",
  },
  {
    channel: "weixin_mp",
    audienceTimezone: CN_TZ,
    tzOffsetMinutes: CN_OFFSET,
    weekdayWindows: [
      slot(8, 0, 8, 30, "公众号早高峰", "Morning commute peak", "prime"),
      slot(20, 30, 21, 30, "公众号晚间深度档", "Evening deep-read peak", "prime"),
      slot(12, 0, 12, 30, "午休次高峰", "Midday secondary slot", "secondary"),
    ],
    weekendWindows: [
      slot(9, 0, 10, 0, "周末早间阅读", "Weekend morning read", "prime"),
      slot(20, 30, 21, 30, "周末晚间阅读", "Weekend evening read", "prime"),
    ],
    rationaleZh: "微信公众号长文早 08:00 与晚 20:30 打开率最稳。",
    rationaleEn: "WeChat Official Account long-form opens peak at 08:00 and 20:30 CST.",
  },
  {
    channel: "weibo",
    audienceTimezone: CN_TZ,
    tzOffsetMinutes: CN_OFFSET,
    weekdayWindows: [
      slot(9, 30, 10, 15, "早通勤热点档", "Morning commute peak", "prime"),
      slot(12, 0, 13, 0, "午间互动高峰", "Midday engagement peak", "prime"),
      slot(19, 30, 21, 0, "晚间讨论档", "Evening discussion peak", "secondary"),
    ],
    weekendWindows: [
      slot(11, 0, 12, 30, "周末午间", "Weekend midday", "prime"),
      slot(20, 0, 21, 30, "周末晚间", "Weekend evening", "prime"),
    ],
    rationaleZh: "微博早 09:30 与午间 12:00 适合话题发酵与转发。",
    rationaleEn: "Weibo topic amplification peaks around 09:30 and 12:00 CST.",
  },
  {
    channel: "kuaishou",
    audienceTimezone: CN_TZ,
    tzOffsetMinutes: CN_OFFSET,
    weekdayWindows: [
      slot(18, 30, 20, 30, "快手晚间黄金档", "Evening prime window", "prime"),
      slot(12, 0, 13, 0, "午休次高峰", "Midday secondary window", "secondary"),
    ],
    weekendWindows: [
      slot(12, 0, 13, 30, "周末午间", "Weekend midday", "prime"),
      slot(19, 0, 21, 0, "周末晚间", "Weekend evening", "prime"),
    ],
    rationaleZh: "快手老铁商业故事晚间 18:30–20:30 完播与评论率最佳。",
    rationaleEn: "Kuaishou business stories perform best at 18:30–20:30 CST.",
  },
  {
    channel: "x",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(8, 30, 10, 30, "美东早高峰（北京 21:30–23:30）", "US East morning peak", "prime"),
      slot(12, 0, 13, 30, "美东午间（北京 01:00–02:30）", "US East lunch peak", "secondary"),
      slot(17, 0, 18, 30, "美东下班（北京 06:00–07:30）", "US East evening commute", "secondary"),
    ],
    weekendWindows: [
      slot(9, 30, 11, 30, "周末美东上午", "Weekend US East morning", "prime"),
      slot(18, 0, 20, 0, "周末美东傍晚", "Weekend US East evening", "secondary"),
    ],
    rationaleZh: "X 全球科技与出海圈在美东 08:30–10:30（北京 21:30–23:30）初始推荐权重最高。",
    rationaleEn: "X reaches peak early velocity during 08:30–10:30 EST.",
  },
  {
    channel: "youtube",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(9, 0, 11, 0, "美东上午 / 华语晚间黄金窗", "US morning / global Chinese evening", "prime"),
      slot(14, 0, 16, 0, "美东下午次高峰", "US afternoon peak", "secondary"),
    ],
    weekendWindows: [
      slot(9, 0, 11, 30, "周末全球华语黄金窗", "Weekend global peak", "prime"),
      slot(14, 0, 16, 0, "周末午后档", "Weekend afternoon", "secondary"),
    ],
    rationaleZh: "YouTube 长视频在美东 09:00–11:00 兼顾北美早间与东亚晚间黄金流。",
    rationaleEn: "YouTube 09:00–11:00 EST overlaps North America morning and Asia evening.",
  },
  {
    channel: "tiktok",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(11, 30, 13, 0, "美东午间高峰", "US East lunch peak", "prime"),
      slot(19, 0, 21, 0, "美东晚间黄金档", "US East evening prime", "prime"),
    ],
    weekendWindows: [
      slot(11, 0, 13, 0, "周末午间", "Weekend midday", "prime"),
      slot(19, 0, 21, 30, "周末晚间", "Weekend evening", "prime"),
    ],
    rationaleZh: "TikTok 在北美午休与晚间 19:00–21:00 完播与转发率最高。",
    rationaleEn: "TikTok peaks during US East lunch and 19:00–21:00 evening.",
  },
  {
    channel: "linkedin",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(8, 30, 10, 30, "美东职场早高峰", "US business morning peak", "prime"),
      slot(12, 0, 13, 0, "美东午间办公档", "US midday office slot", "secondary"),
    ],
    weekendWindows: [slot(10, 0, 11, 30, "周末轻度阅读", "Weekend light read", "secondary")],
    rationaleZh: "LinkedIn B2B 决策层集中在工作日美东 08:30–10:30（仅走官方 API）。",
    rationaleEn: "LinkedIn B2B decision-makers peak 08:30–10:30 EST weekdays (Official API only).",
  },
  {
    channel: "instagram",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(11, 0, 13, 0, "美东午间档", "US midday window", "prime"),
      slot(19, 0, 21, 0, "美东晚间档", "US evening window", "prime"),
    ],
    weekendWindows: [slot(10, 30, 12, 30, "周末上午", "Weekend morning", "prime")],
    rationaleZh: "Instagram 图文与 Reels 集中在北美午间及晚间（仅走官方 API）。",
    rationaleEn: "Instagram engagement peaks midday and evening EST (Official API only).",
  },
  {
    channel: "facebook",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(9, 0, 11, 0, "美东上午档", "US morning window", "prime"),
      slot(13, 0, 15, 0, "美东午后档", "US afternoon window", "secondary"),
    ],
    weekendWindows: [slot(10, 0, 12, 0, "周末上午", "Weekend morning", "prime")],
    rationaleZh: "Facebook Pages 触达集中在北美上午 09:00–11:00（仅走官方 API）。",
    rationaleEn: "Facebook Pages reach peaks 09:00–11:00 EST (Official API only).",
  },
  {
    channel: "threads",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(8, 30, 10, 0, "美东早间讨论档", "US morning chat peak", "prime"),
      slot(18, 0, 20, 0, "美东晚间讨论档", "US evening chat peak", "prime"),
    ],
    weekendWindows: [slot(10, 0, 12, 0, "周末上午", "Weekend morning", "prime")],
    rationaleZh: "Threads 对话流在早间与晚间活跃（仅走官方 API）。",
    rationaleEn: "Threads conversations peak morning and evening EST (Official API only).",
  },
  {
    channel: "pinterest",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(20, 0, 22, 0, "美东晚间收藏峰", "US evening save peak", "prime"),
      slot(14, 0, 16, 0, "美东午后收藏", "US afternoon browse", "secondary"),
    ],
    weekendWindows: [slot(19, 0, 22, 0, "周末晚间灵感峰", "Weekend evening discovery", "prime")],
    rationaleZh: "Pinterest 搜索与收藏在北美晚间 20:00–22:00 最高。",
    rationaleEn: "Pinterest saves peak 20:00–22:00 EST.",
  },
  {
    channel: "reddit",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(7, 0, 9, 30, "美东早间冲榜档", "US morning frontpage window", "prime"),
      slot(12, 0, 13, 30, "美东午间讨论档", "US midday thread window", "secondary"),
    ],
    weekendWindows: [slot(8, 0, 10, 30, "周末上午冲榜档", "Weekend morning frontpage window", "prime")],
    rationaleZh: "Reddit 帖子在美东 07:00–09:30 首发最容易进入热门榜。",
    rationaleEn: "Reddit threads gain best early karma posted 07:00–09:30 EST.",
  },
  {
    channel: "substack",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(8, 0, 9, 30, "美东收件箱早高峰", "US inbox morning peak", "prime"),
      slot(12, 0, 13, 0, "美东午间阅读", "US midday newsletter read", "secondary"),
    ],
    weekendWindows: [slot(9, 0, 11, 0, "周末晨读期刊档", "Weekend morning newsletter", "prime")],
    rationaleZh: "Substack 通讯周中早 08:00 打开率最高。",
    rationaleEn: "Substack newsletters open best at 08:00 EST weekdays.",
  },
  {
    channel: "bluesky",
    audienceTimezone: US_EAST_TZ,
    tzOffsetMinutes: US_EAST_OFFSET,
    weekdayWindows: [
      slot(9, 0, 11, 0, "美东早间科技圈", "US tech morning peak", "prime"),
      slot(17, 0, 19, 0, "美东傍晚互动档", "US evening engagement", "secondary"),
    ],
    weekendWindows: [slot(10, 0, 12, 0, "周末上午", "Weekend morning", "prime")],
    rationaleZh: "Bluesky 科技社群活跃于美东早 09:00–11:00。",
    rationaleEn: "Bluesky tech audiences peak 09:00–11:00 EST.",
  },
]);

const PROFILE_MAP = new Map<string, PlatformOptimalScheduleProfile>(OPTIMAL_SCHEDULE_MATRIX.map((p) => [p.channel, p]));

const DEFAULT_FALLBACK_PROFILE: PlatformOptimalScheduleProfile = PROFILE_MAP.get("zhihu")!;

export function getPlatformOptimalScheduleProfile(platformOrKey: string): PlatformOptimalScheduleProfile {
  const raw = String(platformOrKey || "")
    .trim()
    .toLowerCase();
  if (raw === "kuaishou" || raw === "video_kuaishou" || raw === "dynamic_kuaishou") {
    return PROFILE_MAP.get("kuaishou")!;
  }
  const core = resolveCoreChannelId(platformOrKey);
  if (core && PROFILE_MAP.has(core)) {
    return PROFILE_MAP.get(core)!;
  }
  return DEFAULT_FALLBACK_PROFILE;
}

export function listOptimalScheduleMatrix(): readonly PlatformOptimalScheduleProfile[] {
  return OPTIMAL_SCHEDULE_MATRIX;
}

function roundUpTo15Min(tsMs: number): number {
  const step = 15 * 60_000;
  return Math.ceil(tsMs / step) * step;
}

export function findNextOptimalWindowMs(input: {
  platform: string;
  contentType?: string;
  fromMs?: number;
  occupiedMs?: readonly number[];
  minIntervalMs?: number;
  isNativeSchedule?: boolean;
  timezoneOffsetMinutes?: number;
}): NextOptimalWindowResult {
  const profile = getPlatformOptimalScheduleProfile(input.platform);
  const fromMs = typeof input.fromMs === "number" && Number.isFinite(input.fromMs) ? input.fromMs : Date.now();
  const tzOffsetMin =
    typeof input.timezoneOffsetMinutes === "number" && Number.isFinite(input.timezoneOffsetMinutes)
      ? input.timezoneOffsetMinutes
      : profile.tzOffsetMinutes;
  const tzOffsetMs = tzOffsetMin * 60_000;
  const minGap = Math.max(60_000, input.minIntervalMs ?? 30 * 60_000);
  const occupied = Array.from(input.occupiedMs ?? []);
  occupied.sort((a, b) => a - b);
  const isNative = Boolean(input.isNativeSchedule);
  const isFree = (candidateMs: number) => occupied.every((occ) => Math.abs(occ - candidateMs) >= minGap);

  // Scan up to 14 local days ahead in the target audience timezone.
  const localNow = new Date(fromMs + tzOffsetMs);
  const baseYear = localNow.getUTCFullYear();
  const baseMonth = localNow.getUTCMonth();
  const baseDate = localNow.getUTCDate();

  for (let dayOffset = 0; dayOffset < 14; dayOffset += 1) {
    const dayStartUtcAsLocal = Date.UTC(baseYear, baseMonth, baseDate + dayOffset, 0, 0, 0, 0);
    const weekday = new Date(dayStartUtcAsLocal).getUTCDay();
    const isWeekend = weekday === 0 || weekday === 6;

    const baseList =
      input.contentType === "article" && profile.articleOverrideWindows?.length
        ? profile.articleOverrideWindows
        : input.contentType === "video" && profile.videoOverrideWindows?.length
          ? profile.videoOverrideWindows
          : isWeekend
            ? profile.weekendWindows
            : profile.weekdayWindows;

    const sortedWindows = Array.from(baseList);
    sortedWindows.sort((a, b) => a.startHour * 60 + a.startMinute - (b.startHour * 60 + b.startMinute));

    for (const win of sortedWindows) {
      const winStartMs = dayStartUtcAsLocal + (win.startHour * 60 + win.startMinute) * 60_000 - tzOffsetMs;
      const winEndMs = dayStartUtcAsLocal + (win.endHour * 60 + win.endMinute) * 60_000 - tzOffsetMs;
      let candidateMs = isNative ? roundUpTo15Min(winStartMs) : winStartMs;
      if (candidateMs < fromMs) {
        candidateMs = isNative ? roundUpTo15Min(fromMs) : fromMs;
      }
      if (candidateMs > winEndMs) continue;

      while (candidateMs <= winEndMs) {
        if (isFree(candidateMs)) {
          return {
            channel: profile.channel,
            timestampMs: candidateMs,
            date: new Date(candidateMs).toISOString(),
            windowLabelZh: win.labelZh,
            windowLabelEn: win.labelEn,
            tier: win.tier,
            audienceTimezone: profile.audienceTimezone,
            tzOffsetMinutes: tzOffsetMin,
            rationaleZh: profile.rationaleZh,
            rationaleEn: profile.rationaleEn,
            shiftedFromNowMinutes: Math.max(0, Math.round((candidateMs - fromMs) / 60_000)),
          };
        }
        candidateMs += isNative ? Math.max(15 * 60_000, minGap) : minGap;
      }
    }
  }

  // Defensive fallback if all 14 days of peak slots are saturated.
  const fallbackMs = isNative ? roundUpTo15Min(fromMs) : fromMs;
  const firstWin = profile.weekdayWindows[0]!;
  return {
    channel: profile.channel,
    timestampMs: fallbackMs,
    date: new Date(fallbackMs).toISOString(),
    windowLabelZh: firstWin.labelZh,
    windowLabelEn: firstWin.labelEn,
    tier: firstWin.tier,
    audienceTimezone: profile.audienceTimezone,
    tzOffsetMinutes: tzOffsetMin,
    rationaleZh: profile.rationaleZh,
    rationaleEn: profile.rationaleEn,
    shiftedFromNowMinutes: 0,
  };
}
