// Unified multi-account connected platform model shared by PostPilot Extension UI,
// Background Service Worker, and Cloud Relay sync.
export const CONNECTED_ACCOUNTS_STORAGE_KEY = "postpilot.connected_accounts.v1";
export const PROFILE_META_STORAGE_KEY = "postpilot.profile.meta";

export type AccountConnectionState = "connected" | "standby" | "needs_reauth";
export type AccountConnectionSource = "browser_profile" | "official_api";

export interface ConnectedAccountStats {
  publishedCount: number;
  queuedCount: number;
  pausedCount?: number;
  lastPublishedAt?: number;
}

export interface ConnectedAccountRecord {
  /** Globally unique slot id, e.g. "bilibili:profile-default:12345" or "weixin:api:wx1234" */
  id: string;
  /** Platform family key matching PlatformInfo.accountKey, e.g. "bilibili" | "douyin" | "weixin" */
  accountKey: string;
  /** Platform-native account id (mid, sec_uid, screen_name, appId, etc.) */
  providerAccountId: string;
  /** Human display name shown immediately after the platform name */
  username: string;
  /** Optional handle, masked AppID, or custom note */
  handleOrNote?: string;
  avatarUrl?: string;
  profileUrl?: string;
  description?: string;
  followerCount?: number;
  source: AccountConnectionSource;
  profileId: string;
  profileLabel: string;
  state: AccountConnectionState;
  isDefaultForPlatform?: boolean;
  lastVerifiedAt: number;
  stats?: ConnectedAccountStats;
}

export interface BrowserProfileSlotInfo {
  profileId: string;
  profileLabel: string;
  online: boolean;
  isDefault?: boolean;
  extensionId?: string;
  lastContact?: number;
}

export interface ConnectedPlatformGroup {
  accountKey: string;
  platformNameZh: string;
  platformNameEn: string;
  homeUrl: string;
  iconPlatformId: string;
  accounts: ConnectedAccountRecord[];
}

export interface ConnectedAccountsSnapshot {
  revision: number;
  updatedAt: number;
  profiles: BrowserProfileSlotInfo[];
  records: ConnectedAccountRecord[];
  connectedPlatforms: ConnectedPlatformGroup[];
}

export interface CoreAccountPlatformMeta {
  accountKey: string;
  platformNameZh: string;
  platformNameEn: string;
  homeUrl: string;
  iconPlatformId: string;
  supportsOfficialApi?: boolean;
}

export const CORE_ACCOUNT_PLATFORMS: readonly CoreAccountPlatformMeta[] = [
  {
    accountKey: "bilibili",
    platformNameZh: "哔哩哔哩",
    platformNameEn: "Bilibili",
    homeUrl: "https://member.bilibili.com/platform/home",
    iconPlatformId: "VIDEO_BILIBILI",
  },
  {
    accountKey: "douyin",
    platformNameZh: "抖音",
    platformNameEn: "Douyin",
    homeUrl: "https://creator.douyin.com/",
    iconPlatformId: "VIDEO_DOUYIN",
  },
  {
    accountKey: "rednote",
    platformNameZh: "小红书",
    platformNameEn: "RedNote",
    homeUrl: "https://creator.xiaohongshu.com/",
    iconPlatformId: "VIDEO_REDNOTE",
  },
  {
    accountKey: "weixinchannel",
    platformNameZh: "微信视频号",
    platformNameEn: "WeChat Channels",
    homeUrl: "https://channels.weixin.qq.com/platform",
    iconPlatformId: "VIDEO_WEIXINCHANNEL",
  },
  {
    accountKey: "weixin",
    platformNameZh: "微信公众号",
    platformNameEn: "WeChat Official Account",
    homeUrl: "https://mp.weixin.qq.com/",
    iconPlatformId: "ARTICLE_WEIXIN",
    supportsOfficialApi: true,
  },
  {
    accountKey: "kuaishou",
    platformNameZh: "快手",
    platformNameEn: "Kuaishou",
    homeUrl: "https://cp.kuaishou.com/article/publish/video",
    iconPlatformId: "VIDEO_KUAISHOU",
  },
  {
    accountKey: "zhihu",
    platformNameZh: "知乎",
    platformNameEn: "Zhihu",
    homeUrl: "https://www.zhihu.com/creator",
    iconPlatformId: "VIDEO_ZHIHU",
  },
  {
    accountKey: "weibo",
    platformNameZh: "微博",
    platformNameEn: "Weibo",
    homeUrl: "https://weibo.com/",
    iconPlatformId: "VIDEO_WEIBO",
  },
  {
    accountKey: "youtube",
    platformNameZh: "YouTube",
    platformNameEn: "YouTube",
    homeUrl: "https://studio.youtube.com/",
    iconPlatformId: "VIDEO_YOUTUBE",
  },
  {
    accountKey: "x",
    platformNameZh: "X",
    platformNameEn: "X",
    homeUrl: "https://x.com/home",
    iconPlatformId: "DYNAMIC_X",
  },
  {
    accountKey: "linkedin",
    platformNameZh: "LinkedIn",
    platformNameEn: "LinkedIn",
    homeUrl: "https://www.linkedin.com/feed/",
    iconPlatformId: "DYNAMIC_LINKEDIN",
  },
  {
    accountKey: "tiktok",
    platformNameZh: "TikTok",
    platformNameEn: "TikTok",
    homeUrl: "https://www.tiktok.com/tiktokstudio",
    iconPlatformId: "VIDEO_TIKTOK",
  },
  {
    accountKey: "facebook",
    platformNameZh: "Facebook",
    platformNameEn: "Facebook",
    homeUrl: "https://www.facebook.com/",
    iconPlatformId: "DYNAMIC_FACEBOOK",
  },
  {
    accountKey: "instagram",
    platformNameZh: "Instagram",
    platformNameEn: "Instagram",
    homeUrl: "https://www.instagram.com/",
    iconPlatformId: "DYNAMIC_INSTAGRAM",
  },
  {
    accountKey: "threads",
    platformNameZh: "Threads",
    platformNameEn: "Threads",
    homeUrl: "https://www.threads.com/",
    iconPlatformId: "DYNAMIC_THREADS",
  },
] as const;

export const CORE_ACCOUNT_KEYS: readonly string[] = CORE_ACCOUNT_PLATFORMS.map((p) => p.accountKey);

const CORE_META_BY_KEY = new Map<string, CoreAccountPlatformMeta>(
  CORE_ACCOUNT_PLATFORMS.map((meta) => [meta.accountKey, meta]),
);

export function getCoreAccountPlatformMeta(accountKey: string): CoreAccountPlatformMeta | undefined {
  return CORE_META_BY_KEY.get(accountKey.toLowerCase());
}

/** Resolve unified accountKey from any platform identifier (e.g. "VIDEO_BILIBILI" -> "bilibili"). */
export function resolveAccountKeyForPlatformName(platformName: string): string {
  const raw = String(platformName || "").trim();
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (CORE_META_BY_KEY.has(lower)) return lower;
  const stripped = lower.replace(/^(?:video|dynamic|article|podcast)_/, "");
  if (stripped === "wechat" || stripped === "wechat_mp" || stripped === "mp_weixin") return "weixin";
  if (stripped === "twitter") return "x";
  if (stripped === "xiaohongshu" || stripped === "xhs") return "rednote";
  if (stripped === "channels" || stripped === "weixin_channel") return "weixinchannel";
  return stripped;
}

const STATE_RANK: Record<AccountConnectionState, number> = {
  connected: 0,
  standby: 1,
  needs_reauth: 2,
};

export function sortConnectedAccounts(records: readonly ConnectedAccountRecord[]): ConnectedAccountRecord[] {
  const list: ConnectedAccountRecord[] = [];
  for (const item of records) list.push(item);
  list.sort((a, b) => {
    const stateDiff = (STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9);
    if (stateDiff !== 0) return stateDiff;
    if (a.isDefaultForPlatform !== b.isDefaultForPlatform) return a.isDefaultForPlatform ? -1 : 1;
    if (a.source !== b.source) return a.source === "official_api" ? -1 : 1;
    return b.lastVerifiedAt - a.lastVerifiedAt;
  });
  return list;
}

export function groupConnectedAccountsByPlatform(records: readonly ConnectedAccountRecord[]): ConnectedPlatformGroup[] {
  const byKey = new Map<string, ConnectedAccountRecord[]>();
  for (const record of records) {
    if (!record || !record.accountKey || !record.username) continue;
    const key = resolveAccountKeyForPlatformName(record.accountKey);
    const list = byKey.get(key) ?? [];
    list.push({ ...record, accountKey: key });
    byKey.set(key, list);
  }
  const groups: ConnectedPlatformGroup[] = [];
  const seen = new Set<string>();
  for (const meta of CORE_ACCOUNT_PLATFORMS) {
    const items = byKey.get(meta.accountKey);
    if (!items?.length) continue;
    seen.add(meta.accountKey);
    groups.push({
      accountKey: meta.accountKey,
      platformNameZh: meta.platformNameZh,
      platformNameEn: meta.platformNameEn,
      homeUrl: meta.homeUrl,
      iconPlatformId: meta.iconPlatformId,
      accounts: sortConnectedAccounts(items),
    });
  }
  for (const [key, items] of byKey.entries()) {
    if (seen.has(key) || !items.length) continue;
    groups.push({
      accountKey: key,
      platformNameZh: key,
      platformNameEn: key,
      homeUrl: items[0]?.profileUrl || "",
      iconPlatformId: `DYNAMIC_${key.toUpperCase()}`,
      accounts: sortConnectedAccounts(items),
    });
  }
  return groups;
}

export function formatPlatformAccountSuffix(accounts: readonly ConnectedAccountRecord[], maxVisible = 2): string {
  const active = sortConnectedAccounts(accounts).filter((a) => a.username.trim().length > 0);
  if (!active.length) return "";
  const shown = active.slice(0, maxVisible).map((a) => a.username.trim());
  const extra = active.length - shown.length;
  return extra > 0 ? `${shown.join("、")} +${extra}` : shown.join("、");
}

export function resolveSelectedAccountsForPlatform(
  platformName: string,
  draftPlatformAccounts: Record<string, string[]> | undefined,
  allRecords: readonly ConnectedAccountRecord[],
): ConnectedAccountRecord[] {
  const key = resolveAccountKeyForPlatformName(platformName);
  const available = sortConnectedAccounts(
    allRecords.filter((r) => resolveAccountKeyForPlatformName(r.accountKey) === key),
  );
  if (!available.length) return [];
  const explicitIds = draftPlatformAccounts?.[platformName];
  if (Array.isArray(explicitIds) && explicitIds.length > 0) {
    const matched = explicitIds
      .map((id) => available.find((r) => r.id === id))
      .filter((r): r is ConnectedAccountRecord => Boolean(r));
    if (matched.length > 0) return matched;
  }
  const preferred = available.find((r) => r.state === "connected") ?? available[0];
  return preferred ? [preferred] : [];
}

export function buildFallbackSnapshotFromLegacyMap(
  legacyMap:
    | Record<
        string,
        {
          provider?: string;
          accountId?: string;
          username?: string;
          description?: string;
          profileUrl?: string;
          avatarUrl?: string;
          followerCount?: number;
        }
      >
    | null
    | undefined,
  profileId = "profile-default",
  profileLabel = "默认空间",
): ConnectedAccountsSnapshot {
  const now = Date.now();
  const records: ConnectedAccountRecord[] = [];
  if (legacyMap && typeof legacyMap === "object") {
    for (const [key, info] of Object.entries(legacyMap)) {
      if (!info || typeof info !== "object") continue;
      const username = String(info.username || "").trim();
      const providerAccountId = String(info.accountId || "").trim();
      if (!username || !providerAccountId) continue;
      const normalizedKey = resolveAccountKeyForPlatformName(key);
      records.push({
        id: `${normalizedKey}:${profileId}:${providerAccountId}`,
        accountKey: normalizedKey,
        providerAccountId,
        username,
        avatarUrl: info.avatarUrl,
        profileUrl: info.profileUrl,
        description: info.description,
        followerCount: typeof info.followerCount === "number" ? info.followerCount : undefined,
        source: "browser_profile",
        profileId,
        profileLabel,
        state: "connected",
        isDefaultForPlatform: true,
        lastVerifiedAt: now,
      });
    }
  }
  return {
    revision: 0,
    updatedAt: now,
    profiles: [{ profileId, profileLabel, online: true, isDefault: true, lastContact: now }],
    records,
    connectedPlatforms: groupConnectedAccountsByPlatform(records),
  };
}

export function parseConnectedAccountsSnapshot(raw: unknown): ConnectedAccountsSnapshot | null {
  if (!raw) return null;
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Partial<ConnectedAccountsSnapshot>;
  if (!Array.isArray(rec.records)) return null;
  return {
    revision: typeof rec.revision === "number" ? rec.revision : 0,
    updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now(),
    profiles: Array.isArray(rec.profiles) ? rec.profiles : [],
    records: rec.records,
    connectedPlatforms:
      Array.isArray(rec.connectedPlatforms) && rec.connectedPlatforms.length > 0
        ? rec.connectedPlatforms
        : groupConnectedAccountsByPlatform(rec.records),
  };
}

export async function readStoredConnectedAccountsSnapshot(): Promise<ConnectedAccountsSnapshot | null> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return null;
  try {
    const bag = await chrome.storage.local.get(CONNECTED_ACCOUNTS_STORAGE_KEY);
    return parseConnectedAccountsSnapshot(bag?.[CONNECTED_ACCOUNTS_STORAGE_KEY]);
  } catch {
    return null;
  }
}

export async function writeStoredConnectedAccountsSnapshot(snapshot: ConnectedAccountsSnapshot): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [CONNECTED_ACCOUNTS_STORAGE_KEY]: snapshot }).catch(() => undefined);
}
