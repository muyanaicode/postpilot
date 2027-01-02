/**
 * Strict-Audit Community Compliance Engine for PostPilot (D-037 / D-043 / D-044).
 *
 * Purely defensive preflight linting, human-assisted account trust ledger (0600 local JSON),
 * 9:1 value-to-promo ratio governor, and cross-post cooldown guard across 9 strict-audit platforms.
 * Zero automation for voting, karma farming, auto-commenting, fake personas, or anti-bot bypass.
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolvePostPilotHome } from "../engines/wechat-mp.js";

export type StrictAuditPlatformId =
  | "reddit"
  | "hackernews"
  | "producthunt"
  | "indiehackers"
  | "v2ex"
  | "zhihu"
  | "rednote"
  | "linkedin"
  | "lobsters_devto";

export type CqsTier = "lowest" | "low" | "moderate" | "high" | "highest";
export type TrustTier = "red" | "yellow" | "green";
export type ReadinessMode = "blocked" | "draft_only" | "ready_with_caution" | "ready";
export type LintSeverity = "info" | "warn" | "block";
export type LintVerdict = "pass" | "warn" | "block";

export interface StrictAuditPlatformPolicy {
  platform: StrictAuditPlatformId;
  displayName: string;
  auditStrictness: "extreme" | "high" | "medium";
  externalLinkTolerance: "zero" | "low" | "contextual" | "normal";
  hashtagsProhibited: boolean;
  stripHashtagsAutomatically: boolean;
  minAccountAgeDays: number;
  minTrustScore: number;
  trustScoreLabel: string;
  defaultValueToPromoRatio: number; // e.g. 9 means 9:1
  crossPostCooldownHours: number;
  maxDailyPosts: number;
  requiresCommunityTarget: boolean;
  requiresOfficialApiOnly: boolean;
  draftFirstBelowAgeDays: number;
  draftFirstBelowScore: number;
  warmupDays: number;
  bannedCopySignals: string[];
  notes: string;
}

export interface AccountTrustProfile {
  platform: StrictAuditPlatformId;
  accountKey: string;
  accountAgeDays: number;
  postKarma: number;
  commentKarma: number;
  cqsTier?: CqsTier;
  warmupDay: number;
  recentValueActions: number;
  recentPromoActions: number;
  strikeCount: number;
  cooldownUntilMs?: number | null;
  updatedAt: string;
}

export interface RecentPostRecord {
  platform: StrictAuditPlatformId;
  title: string;
  subreddit?: string;
  publishedAtMs: number;
  isPromo: boolean;
  url?: string;
}

export interface CommunityTrustLedger {
  schemaVersion: 1;
  updatedAt: string;
  profiles: AccountTrustProfile[];
  recentPosts: RecentPostRecord[];
}

export interface TrustReadinessResult {
  platform: StrictAuditPlatformId;
  accountKey: string;
  tier: TrustTier;
  mode: ReadinessMode;
  trustScore: number;
  promoRatio: number;
  requiredValueActionsBeforePromo: number;
  reasons: string[];
}

export interface ComplianceLintFinding {
  code: string;
  severity: LintSeverity;
  message: string;
  suggestion: string;
}

export interface StrictAuditLintInput {
  platform: StrictAuditPlatformId | string;
  title?: string;
  content: string;
  tags?: string[];
  subreddit?: string;
  flair?: string;
  flairRequired?: boolean;
  externalUrls?: string[];
  recentPosts?: RecentPostRecord[];
  profile?: Partial<AccountTrustProfile> | null;
  isPromo?: boolean;
  nowMs?: number;
}

export interface StrictAuditLintResult {
  platform: StrictAuditPlatformId;
  verdict: LintVerdict;
  recommendedMode: "draft_first" | "publish";
  sanitizedContent: string;
  removedHashtags: string[];
  detectedExternalUrls: string[];
  isLikelyPromo: boolean;
  findings: ComplianceLintFinding[];
  readiness: TrustReadinessResult;
}

export const STRICT_AUDIT_PLATFORM_IDS: readonly StrictAuditPlatformId[] = [
  "reddit",
  "hackernews",
  "producthunt",
  "indiehackers",
  "v2ex",
  "zhihu",
  "rednote",
  "linkedin",
  "lobsters_devto",
] as const;

export const STRICT_AUDIT_PLATFORM_POLICIES: Record<StrictAuditPlatformId, StrictAuditPlatformPolicy> = {
  reddit: {
    platform: "reddit",
    displayName: "Reddit",
    auditStrictness: "extreme",
    externalLinkTolerance: "low",
    hashtagsProhibited: true,
    stripHashtagsAutomatically: true,
    minAccountAgeDays: 30,
    minTrustScore: 100,
    trustScoreLabel: "Comment + Post Karma",
    defaultValueToPromoRatio: 9,
    crossPostCooldownHours: 72,
    maxDailyPosts: 1,
    requiresCommunityTarget: true,
    requiresOfficialApiOnly: false,
    draftFirstBelowAgeDays: 30,
    draftFirstBelowScore: 100,
    warmupDays: 30,
    bannedCopySignals: ["buy now", "limited time", "dm me", "click here", "use code", "discount code", "check out my"],
    notes: "9:1 self-promo ceiling, zero #hashtags, subreddit rules & flair preflight, CQS/Crowd Control aware.",
  },
  hackernews: {
    platform: "hackernews",
    displayName: "Hacker News",
    auditStrictness: "extreme",
    externalLinkTolerance: "contextual",
    hashtagsProhibited: true,
    stripHashtagsAutomatically: true,
    minAccountAgeDays: 14,
    minTrustScore: 50,
    trustScoreLabel: "Karma",
    defaultValueToPromoRatio: 9,
    crossPostCooldownHours: 168,
    maxDailyPosts: 1,
    requiresCommunityTarget: false,
    requiresOfficialApiOnly: false,
    draftFirstBelowAgeDays: 30,
    draftFirstBelowScore: 50,
    warmupDays: 30,
    bannedCopySignals: ["revolutionary", "game-changer", "limited offer", "buy now", "sign up now", "free trial"],
    notes: "Show HN requires working demo and honest technical tone; zero marketing fluff or hashtags.",
  },
  producthunt: {
    platform: "producthunt",
    displayName: "Product Hunt",
    auditStrictness: "high",
    externalLinkTolerance: "normal",
    hashtagsProhibited: true,
    stripHashtagsAutomatically: false,
    minAccountAgeDays: 14,
    minTrustScore: 20,
    trustScoreLabel: "Points / Engagement",
    defaultValueToPromoRatio: 5,
    crossPostCooldownHours: 168,
    maxDailyPosts: 1,
    requiresCommunityTarget: false,
    requiresOfficialApiOnly: false,
    draftFirstBelowAgeDays: 14,
    draftFirstBelowScore: 20,
    warmupDays: 14,
    bannedCopySignals: ["upvote us", "support us for reward", "giveaway for vote", "guaranteed #1"],
    notes: "Strictly zero vote-ring solicitation or fake maker accounts.",
  },
  indiehackers: {
    platform: "indiehackers",
    displayName: "Indie Hackers",
    auditStrictness: "high",
    externalLinkTolerance: "contextual",
    hashtagsProhibited: true,
    stripHashtagsAutomatically: false,
    minAccountAgeDays: 7,
    minTrustScore: 10,
    trustScoreLabel: "Reputation",
    defaultValueToPromoRatio: 9,
    crossPostCooldownHours: 72,
    maxDailyPosts: 1,
    requiresCommunityTarget: false,
    requiresOfficialApiOnly: false,
    draftFirstBelowAgeDays: 14,
    draftFirstBelowScore: 10,
    warmupDays: 14,
    bannedCopySignals: ["buy now", "dm for link", "passive income guaranteed", "limited spots"],
    notes: "Lead with transparent metrics, lessons, and failures; avoid bare landing-page drops.",
  },
  v2ex: {
    platform: "v2ex",
    displayName: "V2EX",
    auditStrictness: "extreme",
    externalLinkTolerance: "low",
    hashtagsProhibited: true,
    stripHashtagsAutomatically: true,
    minAccountAgeDays: 30,
    minTrustScore: 50,
    trustScoreLabel: "活跃度/铜币",
    defaultValueToPromoRatio: 9,
    crossPostCooldownHours: 168,
    maxDailyPosts: 1,
    requiresCommunityTarget: true,
    requiresOfficialApiOnly: false,
    draftFirstBelowAgeDays: 30,
    draftFirstBelowScore: 50,
    warmupDays: 30,
    bannedCopySignals: ["加微信", "私信领取", "限时特惠", "扫码进群", "推广", "优惠码"],
    notes: "推广类必须进 /go/promotions 节点，禁止水贴、软广伪装及频繁外链。",
  },
  zhihu: {
    platform: "zhihu",
    displayName: "知乎",
    auditStrictness: "high",
    externalLinkTolerance: "low",
    hashtagsProhibited: false,
    stripHashtagsAutomatically: false,
    minAccountAgeDays: 14,
    minTrustScore: 300,
    trustScoreLabel: "盐值",
    defaultValueToPromoRatio: 8,
    crossPostCooldownHours: 48,
    maxDailyPosts: 2,
    requiresCommunityTarget: false,
    requiresOfficialApiOnly: false,
    draftFirstBelowAgeDays: 14,
    draftFirstBelowScore: 350,
    warmupDays: 21,
    bannedCopySignals: ["加v", "私信领资料", "扫码领取", "vx:", "微信:", "包过", "稳赚"],
    notes: "瓦力保镖与盐值风控敏感；商业引流词与高频外链易折叠或限流。",
  },
  rednote: {
    platform: "rednote",
    displayName: "小红书",
    auditStrictness: "extreme",
    externalLinkTolerance: "zero",
    hashtagsProhibited: false,
    stripHashtagsAutomatically: false,
    minAccountAgeDays: 14,
    minTrustScore: 50,
    trustScoreLabel: "账号健康分",
    defaultValueToPromoRatio: 9,
    crossPostCooldownHours: 48,
    maxDailyPosts: 2,
    requiresCommunityTarget: false,
    requiresOfficialApiOnly: false,
    draftFirstBelowAgeDays: 14,
    draftFirstBelowScore: 50,
    warmupDays: 21,
    bannedCopySignals: ["加微信", "vx", "威信", "私信发你", "外部链接", "全网第一", "100%有效", "最便宜"],
    notes: "零站外导流容忍；避开绝对化广告法违禁词及微信号谐音。",
  },
  linkedin: {
    platform: "linkedin",
    displayName: "LinkedIn",
    auditStrictness: "extreme",
    externalLinkTolerance: "contextual",
    hashtagsProhibited: false,
    stripHashtagsAutomatically: false,
    minAccountAgeDays: 30,
    minTrustScore: 50,
    trustScoreLabel: "SSI / Connections",
    defaultValueToPromoRatio: 8,
    crossPostCooldownHours: 24,
    maxDailyPosts: 1,
    requiresCommunityTarget: false,
    requiresOfficialApiOnly: true,
    draftFirstBelowAgeDays: 30,
    draftFirstBelowScore: 50,
    warmupDays: 30,
    bannedCopySignals: ["comment 'interested'", "dm me for free", "guaranteed leads"],
    notes: "Locked to official API only (Channel A); DOM injection blocked by default to protect account health.",
  },
  lobsters_devto: {
    platform: "lobsters_devto",
    displayName: "Lobste.rs / Dev.to",
    auditStrictness: "high",
    externalLinkTolerance: "contextual",
    hashtagsProhibited: true,
    stripHashtagsAutomatically: true,
    minAccountAgeDays: 14,
    minTrustScore: 20,
    trustScoreLabel: "Community Karma",
    defaultValueToPromoRatio: 9,
    crossPostCooldownHours: 168,
    maxDailyPosts: 1,
    requiresCommunityTarget: false,
    requiresOfficialApiOnly: false,
    draftFirstBelowAgeDays: 14,
    draftFirstBelowScore: 20,
    warmupDays: 21,
    bannedCopySignals: ["buy now", "limited time offer", "sign up for free trial", "game-changing"],
    notes: "Engineering-first community norms; disclose authorship clearly and prefer deep technical write-ups.",
  },
};

const PLATFORM_ALIASES: Record<string, StrictAuditPlatformId> = {
  reddit: "reddit",
  dynamic_reddit: "reddit",
  article_reddit: "reddit",
  hn: "hackernews",
  hackernews: "hackernews",
  "hacker news": "hackernews",
  producthunt: "producthunt",
  "product hunt": "producthunt",
  indiehackers: "indiehackers",
  "indie hackers": "indiehackers",
  v2ex: "v2ex",
  zhihu: "zhihu",
  article_zhihu: "zhihu",
  dynamic_zhihu: "zhihu",
  video_zhihu: "zhihu",
  rednote: "rednote",
  xiaohongshu: "rednote",
  xhs: "rednote",
  dynamic_rednote: "rednote",
  video_rednote: "rednote",
  linkedin: "linkedin",
  dynamic_linkedin: "linkedin",
  lobsters: "lobsters_devto",
  "lobste.rs": "lobsters_devto",
  devto: "lobsters_devto",
  "dev.to": "lobsters_devto",
  lobsters_devto: "lobsters_devto",
};

const LEDGER_FILENAME = "community-trust-ledger.json";
const MAX_RECENT_POSTS = 200;
const URL_REGEX = /https?:\/\/[^\s<>()]+/gi;
const HASHTAG_REGEX = /(^|\s)(#[A-Za-z0-9_\u4e00-\u9fff]{2,})/g;
const UTM_REGEX = /[?&](utm_[a-z]+|ref|aff|promo)=/i;

export function normalizeStrictAuditPlatform(input: string): StrictAuditPlatformId | null {
  const key = (input || "").trim().toLowerCase();
  return PLATFORM_ALIASES[key] ?? null;
}

export function normalizeSubredditName(raw?: string): string {
  return (raw || "")
    .trim()
    .replace(/^https?:\/\/(?:www\.|old\.|new\.)?reddit\.com\/r\//i, "")
    .replace(/^\/?r\//i, "")
    .replace(/\/.*$/, "")
    .trim();
}

export function communityTrustLedgerPath(): string {
  return join(resolvePostPilotHome(), LEDGER_FILENAME);
}

export function buildDefaultTrustProfile(
  platform: StrictAuditPlatformId,
  accountKey = "default",
  nowMs = Date.now(),
): AccountTrustProfile {
  return {
    platform,
    accountKey: accountKey.trim() || "default",
    accountAgeDays: 0,
    postKarma: 0,
    commentKarma: 0,
    warmupDay: 0,
    recentValueActions: 0,
    recentPromoActions: 0,
    strikeCount: 0,
    cooldownUntilMs: null,
    updatedAt: new Date(nowMs).toISOString(),
  };
}

function normalizeTitleForDedup(title: string): string {
  return (title || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function computeTrustScore(profile: AccountTrustProfile): number {
  return Math.max(0, Math.round(profile.postKarma + profile.commentKarma));
}

export function evaluateTrustReadiness(
  profileInput: Partial<AccountTrustProfile> | null | undefined,
  policy: StrictAuditPlatformPolicy,
  nowMs = Date.now(),
): TrustReadinessResult {
  const profile: AccountTrustProfile = {
    ...buildDefaultTrustProfile(policy.platform, profileInput?.accountKey || "default", nowMs),
    ...(profileInput ?? {}),
    platform: policy.platform,
  };
  const trustScore = computeTrustScore(profile);
  const promoDenominator = Math.max(1, profile.recentPromoActions);
  const promoRatio =
    profile.recentPromoActions === 0 ? Number.POSITIVE_INFINITY : profile.recentValueActions / promoDenominator;
  const requiredValueActionsBeforePromo = Math.max(
    0,
    Math.ceil((profile.recentPromoActions + 1) * policy.defaultValueToPromoRatio - profile.recentValueActions),
  );
  const reasons: string[] = [];

  if (profile.cooldownUntilMs && profile.cooldownUntilMs > nowMs) {
    const hoursLeft = Math.ceil((profile.cooldownUntilMs - nowMs) / 3_600_000);
    reasons.push(`Account is in risk cooldown for ~${hoursLeft}h.`);
    return {
      platform: policy.platform,
      accountKey: profile.accountKey,
      tier: "red",
      mode: "blocked",
      trustScore,
      promoRatio,
      requiredValueActionsBeforePromo,
      reasons,
    };
  }

  if (profile.strikeCount >= 2) {
    reasons.push(`${profile.strikeCount} recent moderation strikes recorded — manual recovery required.`);
    return {
      platform: policy.platform,
      accountKey: profile.accountKey,
      tier: "red",
      mode: "blocked",
      trustScore,
      promoRatio,
      requiredValueActionsBeforePromo,
      reasons,
    };
  }

  if (policy.platform === "reddit" && (profile.cqsTier === "lowest" || profile.cqsTier === "low")) {
    reasons.push(`Reddit CQS tier is "${profile.cqsTier}" — stay in draft-only mode until CQS reaches moderate+.`);
    return {
      platform: policy.platform,
      accountKey: profile.accountKey,
      tier: "red",
      mode: "draft_only",
      trustScore,
      promoRatio,
      requiredValueActionsBeforePromo,
      reasons,
    };
  }

  const belowAge = profile.accountAgeDays < policy.draftFirstBelowAgeDays;
  const belowScore = trustScore < policy.draftFirstBelowScore;
  const belowRatio =
    profile.recentPromoActions > 0 &&
    profile.recentValueActions < profile.recentPromoActions * policy.defaultValueToPromoRatio;

  if (belowAge) {
    reasons.push(
      `Account age (${profile.accountAgeDays}d) is below ${policy.draftFirstBelowAgeDays}d recommended warm-up threshold.`,
    );
  }
  if (belowScore) {
    reasons.push(
      `${policy.trustScoreLabel} (${trustScore}) is below ${policy.draftFirstBelowScore} recommended threshold.`,
    );
  }
  if (belowRatio) {
    reasons.push(
      `Value-to-promo ratio (${profile.recentValueActions}:${profile.recentPromoActions}) is below ${policy.defaultValueToPromoRatio}:1.`,
    );
  }
  if (profile.strikeCount === 1) {
    reasons.push("1 prior moderation strike recorded — use extra caution and human review.");
  }

  if (belowAge && belowScore) {
    return {
      platform: policy.platform,
      accountKey: profile.accountKey,
      tier: "red",
      mode: "draft_only",
      trustScore,
      promoRatio,
      requiredValueActionsBeforePromo,
      reasons,
    };
  }

  if (belowAge || belowScore || belowRatio || profile.strikeCount === 1) {
    return {
      platform: policy.platform,
      accountKey: profile.accountKey,
      tier: "yellow",
      mode: belowRatio ? "draft_only" : "ready_with_caution",
      trustScore,
      promoRatio,
      requiredValueActionsBeforePromo,
      reasons,
    };
  }

  return {
    platform: policy.platform,
    accountKey: profile.accountKey,
    tier: "green",
    mode: "ready",
    trustScore,
    promoRatio,
    requiredValueActionsBeforePromo: 0,
    reasons: ["Account meets recommended age, trust score, and value-to-promo ratio thresholds."],
  };
}

export function lintStrictAuditPost(input: StrictAuditLintInput): StrictAuditLintResult {
  const platform = normalizeStrictAuditPlatform(String(input.platform)) ?? "reddit";
  const policy = STRICT_AUDIT_PLATFORM_POLICIES[platform];
  const nowMs = input.nowMs ?? Date.now();
  const rawContent = input.content || "";
  const title = (input.title || "").trim();
  const findings: ComplianceLintFinding[] = [];
  const removedHashtags: string[] = [];

  // Detect hashtags in body + passed tags array
  let sanitizedContent = rawContent;
  const bodyHashtags = Array.from(rawContent.matchAll(HASHTAG_REGEX), (m) => m[2]);
  const tagItems = (input.tags || []).map((t) => `#${String(t).replace(/^#+/, "")}`).filter((t) => t.length > 1);
  if (policy.hashtagsProhibited && (bodyHashtags.length > 0 || tagItems.length > 0)) {
    const uniqueFound = Array.from(new Set([...bodyHashtags, ...tagItems]));
    if (policy.stripHashtagsAutomatically) {
      sanitizedContent = rawContent
        .replace(HASHTAG_REGEX, (_match, lead: string, tag: string) => {
          removedHashtags.push(tag);
          return lead;
        })
        .replace(/[ \t]{2,}/g, " ")
        .trim();
      for (const t of tagItems) {
        if (!removedHashtags.includes(t)) removedHashtags.push(t);
      }
    }
    findings.push({
      code: "HASHTAGS_PROHIBITED",
      severity: "warn",
      message: `${policy.displayName} penalizes #hashtags (${uniqueFound.slice(0, 6).join(", ")}).`,
      suggestion: "Remove hashtags and use natural topic prose or community flair instead.",
    });
  }

  // Detect external URLs & UTM promo tags
  const inlineUrls = Array.from(rawContent.matchAll(URL_REGEX), (m) => m[0]);
  const detectedExternalUrls = Array.from(new Set([...(input.externalUrls || []), ...inlineUrls]));
  const hasUtm = detectedExternalUrls.some((u) => UTM_REGEX.test(u));

  if (detectedExternalUrls.length > 0 && policy.externalLinkTolerance === "zero") {
    findings.push({
      code: "EXTERNAL_LINK_PROHIBITED",
      severity: "block",
      message: `${policy.displayName} blocks external promotional links in posts.`,
      suggestion: "Remove external URLs from the body and keep pure native content.",
    });
  } else if (detectedExternalUrls.length >= 2 && policy.externalLinkTolerance === "low") {
    findings.push({
      code: "EXCESSIVE_EXTERNAL_LINKS",
      severity: "warn",
      message: `Detected ${detectedExternalUrls.length} external links for ${policy.displayName} (low link tolerance).`,
      suggestion: "Keep at most 1 contextual reference link or share links only when readers ask.",
    });
  }

  if (hasUtm) {
    findings.push({
      code: "PROMO_TRACKING_URL",
      severity: "warn",
      message: "External link contains UTM/affiliate/promo query parameters, which trigger spam filters.",
      suggestion: "Use a clean canonical URL without tracking parameters.",
    });
  }

  // Detect hard-sell copy signals
  const lowered = `${title}\n${rawContent}`.toLowerCase();
  const matchedSignals = policy.bannedCopySignals.filter((s) => lowered.includes(s.toLowerCase()));
  if (matchedSignals.length > 0) {
    findings.push({
      code: "HARD_SELL_COPY",
      severity: policy.platform === "rednote" && matchedSignals.length >= 1 ? "block" : "warn",
      message: `Promotional or restricted phrases detected: ${matchedSignals.slice(0, 5).join(", ")}.`,
      suggestion: "Rewrite with plain, factual language focusing on what the reader learns.",
    });
  }

  // Community target (subreddit / V2EX node) & required flair
  const cleanSubreddit = normalizeSubredditName(input.subreddit);
  if (policy.requiresCommunityTarget && !cleanSubreddit) {
    findings.push({
      code: "COMMUNITY_TARGET_MISSING",
      severity: "block",
      message: `${policy.displayName} requires an explicit target ${platform === "reddit" ? "subreddit" : "node"}.`,
      suggestion:
        platform === "reddit"
          ? "Set platformSettings.subreddit (e.g. 'SaaS') and inspect subreddit rules first."
          : "Choose the matching community node (use /go/promotions for product shares).",
    });
  }
  if (platform === "reddit" && input.flairRequired && !(input.flair || "").trim()) {
    findings.push({
      code: "REQUIRED_FLAIR_MISSING",
      severity: "block",
      message: `Subreddit r/${cleanSubreddit || "<unknown>"} requires a post flair.`,
      suggestion: "Pick a valid flair from the subreddit flair list before submitting.",
    });
  }

  // Official API-only lock notice
  if (policy.requiresOfficialApiOnly) {
    findings.push({
      code: "OFFICIAL_API_ONLY",
      severity: "info",
      message: `${policy.displayName} requires Official API publishing; browser DOM automation stays locked off.`,
      suggestion: "Connect an authorized Official API app before scheduling.",
    });
  }

  // Cross-post duplicate title cooldown check
  const normalizedTitle = normalizeTitleForDedup(title);
  if (normalizedTitle && input.recentPosts?.length) {
    const windowMs = policy.crossPostCooldownHours * 3_600_000;
    const dup = input.recentPosts.find(
      (p) =>
        p.platform === platform &&
        nowMs - p.publishedAtMs >= 0 &&
        nowMs - p.publishedAtMs < windowMs &&
        normalizeTitleForDedup(p.title) === normalizedTitle,
    );
    if (dup) {
      const hoursAgo = Math.max(0, Math.round((nowMs - dup.publishedAtMs) / 3_600_000));
      findings.push({
        code: "CROSSPOST_COOLDOWN_VIOLATION",
        severity: "block",
        message: `Similar title was posted on ${policy.displayName} ${hoursAgo}h ago (cooldown ${policy.crossPostCooldownHours}h).`,
        suggestion: "Wait for cooldown expiry or write an original community-specific post.",
      });
    }
  }

  // Evaluate trust readiness & 9:1 value-to-promo budget
  const isLikelyPromo = Boolean(
    input.isPromo ||
      hasUtm ||
      matchedSignals.length > 0 ||
      (detectedExternalUrls.length > 0 && policy.externalLinkTolerance !== "normal"),
  );
  const readiness = evaluateTrustReadiness(input.profile, policy, nowMs);
  if (
    isLikelyPromo &&
    readiness.requiredValueActionsBeforePromo > 0 &&
    input.profile &&
    (input.profile.recentPromoActions ?? 0) > 0
  ) {
    findings.push({
      code: "PROMO_RATIO_EXCEEDED",
      severity: "block",
      message: `This promo post would exceed the ${policy.defaultValueToPromoRatio}:1 value-to-promo budget.`,
      suggestion: `Complete ${readiness.requiredValueActionsBeforePromo} helpful non-promotional contributions first.`,
    });
  } else if (readiness.mode === "blocked") {
    findings.push({
      code: "ACCOUNT_TRUST_BLOCKED",
      severity: "block",
      message: readiness.reasons[0] || "Account is blocked or in cooldown.",
      suggestion: "Pause posting until cooldown ends and review account standing manually.",
    });
  } else if (readiness.mode === "draft_only") {
    findings.push({
      code: "DRAFT_FIRST_RECOMMENDED",
      severity: "warn",
      message: readiness.reasons[0] || "Account trust score recommends draft-only human review.",
      suggestion: "Prepare as a draft for human review instead of auto-publishing.",
    });
  }

  const hasBlock = findings.some((f) => f.severity === "block");
  const hasWarn = findings.some((f) => f.severity === "warn");
  const verdict: LintVerdict = hasBlock ? "block" : hasWarn ? "warn" : "pass";
  const recommendedMode: "draft_first" | "publish" =
    hasBlock || readiness.mode === "blocked" || readiness.mode === "draft_only" ? "draft_first" : "publish";

  return {
    platform,
    verdict,
    recommendedMode,
    sanitizedContent,
    removedHashtags,
    detectedExternalUrls,
    isLikelyPromo,
    findings,
    readiness,
  };
}

export async function readCommunityTrustLedger(): Promise<CommunityTrustLedger> {
  const filePath = communityTrustLedgerPath();
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8")) as Partial<CommunityTrustLedger>;
    return {
      schemaVersion: 1,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
      profiles: Array.isArray(raw.profiles) ? raw.profiles : [],
      recentPosts: Array.isArray(raw.recentPosts) ? raw.recentPosts.slice(-MAX_RECENT_POSTS) : [],
    };
  } catch {
    return {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      profiles: [],
      recentPosts: [],
    };
  }
}

async function persistCommunityTrustLedger(ledger: CommunityTrustLedger): Promise<CommunityTrustLedger> {
  const home = resolvePostPilotHome();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const target = communityTrustLedgerPath();
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  const payload: CommunityTrustLedger = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    profiles: ledger.profiles,
    recentPosts: ledger.recentPosts.slice(-MAX_RECENT_POSTS),
  };
  await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, target);
  await chmod(target, 0o600).catch(() => undefined);
  return payload;
}

export async function upsertAccountTrustProfile(
  patch: Partial<AccountTrustProfile> & { platform: StrictAuditPlatformId | string; accountKey?: string },
  nowMs = Date.now(),
): Promise<AccountTrustProfile> {
  const platform = normalizeStrictAuditPlatform(String(patch.platform));
  if (!platform) {
    throw new Error(`Unsupported strict-audit platform: ${String(patch.platform)}`);
  }
  const accountKey = (patch.accountKey || "default").trim() || "default";
  const ledger = await readCommunityTrustLedger();
  const idx = ledger.profiles.findIndex((p) => p.platform === platform && p.accountKey === accountKey);
  const base = idx >= 0 ? ledger.profiles[idx] : buildDefaultTrustProfile(platform, accountKey, nowMs);
  const next: AccountTrustProfile = {
    ...base,
    platform,
    accountKey,
    ...(typeof patch.accountAgeDays === "number" && Number.isFinite(patch.accountAgeDays)
      ? { accountAgeDays: Math.max(0, patch.accountAgeDays) }
      : {}),
    ...(typeof patch.postKarma === "number" && Number.isFinite(patch.postKarma)
      ? { postKarma: Math.max(0, Math.round(patch.postKarma)) }
      : {}),
    ...(typeof patch.commentKarma === "number" && Number.isFinite(patch.commentKarma)
      ? { commentKarma: Math.max(0, Math.round(patch.commentKarma)) }
      : {}),
    ...(patch.cqsTier === "lowest" ||
    patch.cqsTier === "low" ||
    patch.cqsTier === "moderate" ||
    patch.cqsTier === "high" ||
    patch.cqsTier === "highest"
      ? { cqsTier: patch.cqsTier }
      : {}),
    ...(typeof patch.warmupDay === "number" && Number.isFinite(patch.warmupDay)
      ? { warmupDay: Math.max(0, Math.min(365, Math.round(patch.warmupDay))) }
      : {}),
    ...(typeof patch.recentValueActions === "number" && Number.isFinite(patch.recentValueActions)
      ? { recentValueActions: Math.max(0, Math.round(patch.recentValueActions)) }
      : {}),
    ...(typeof patch.recentPromoActions === "number" && Number.isFinite(patch.recentPromoActions)
      ? { recentPromoActions: Math.max(0, Math.round(patch.recentPromoActions)) }
      : {}),
    ...(typeof patch.strikeCount === "number" && Number.isFinite(patch.strikeCount)
      ? { strikeCount: Math.max(0, Math.round(patch.strikeCount)) }
      : {}),
    ...(patch.cooldownUntilMs === null
      ? { cooldownUntilMs: null }
      : typeof patch.cooldownUntilMs === "number" && Number.isFinite(patch.cooldownUntilMs)
        ? { cooldownUntilMs: patch.cooldownUntilMs }
        : {}),
    updatedAt: new Date(nowMs).toISOString(),
  };
  if (idx >= 0) ledger.profiles[idx] = next;
  else ledger.profiles.push(next);
  await persistCommunityTrustLedger(ledger);
  return next;
}

export async function recordCommunityAction(
  input: {
    platform: StrictAuditPlatformId | string;
    accountKey?: string;
    kind: "value" | "promo" | "strike" | "cooldown";
    title?: string;
    subreddit?: string;
    url?: string;
    cooldownHours?: number;
  },
  nowMs = Date.now(),
): Promise<{ profile: AccountTrustProfile; readiness: TrustReadinessResult; ledger: CommunityTrustLedger }> {
  const platform = normalizeStrictAuditPlatform(String(input.platform));
  if (!platform) {
    throw new Error(`Unsupported strict-audit platform: ${String(input.platform)}`);
  }
  const accountKey = (input.accountKey || "default").trim() || "default";
  const ledger = await readCommunityTrustLedger();
  const idx = ledger.profiles.findIndex((p) => p.platform === platform && p.accountKey === accountKey);
  const profile: AccountTrustProfile =
    idx >= 0 ? { ...ledger.profiles[idx] } : buildDefaultTrustProfile(platform, accountKey, nowMs);

  if (input.kind === "value") {
    profile.recentValueActions += 1;
  } else if (input.kind === "promo") {
    profile.recentPromoActions += 1;
  } else if (input.kind === "strike") {
    profile.strikeCount += 1;
    const hours = Math.max(24, Math.min(168, input.cooldownHours ?? 72));
    profile.cooldownUntilMs = nowMs + hours * 3_600_000;
  } else if (input.kind === "cooldown") {
    const hours = Math.max(1, Math.min(168, input.cooldownHours ?? 24));
    profile.cooldownUntilMs = nowMs + hours * 3_600_000;
  }
  profile.updatedAt = new Date(nowMs).toISOString();

  if (idx >= 0) ledger.profiles[idx] = profile;
  else ledger.profiles.push(profile);

  if ((input.kind === "value" || input.kind === "promo") && input.title?.trim()) {
    ledger.recentPosts.push({
      platform,
      title: input.title.trim().slice(0, 300),
      ...(input.subreddit ? { subreddit: normalizeSubredditName(input.subreddit) } : {}),
      publishedAtMs: nowMs,
      isPromo: input.kind === "promo",
      ...(input.url ? { url: input.url.trim() } : {}),
    });
  }

  const saved = await persistCommunityTrustLedger(ledger);
  const readiness = evaluateTrustReadiness(profile, STRICT_AUDIT_PLATFORM_POLICIES[platform], nowMs);
  return { profile, readiness, ledger: saved };
}
