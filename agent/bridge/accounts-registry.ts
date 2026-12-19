// Authoritative local Multi-Account Connected Platforms Registry & Isolated Browser Profile Launcher.
// Sync-engine classification (per ~/.agents/rules/sync-engine.md §1):
//   Single-owner local machine LWW registry with monotonic revision persisted at ~/.postpilot/connected-accounts.json (0600).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type WeChatMpAccountSummary, resolvePostPilotHome } from "../engines/wechat-mp.js";

export type AccountConnectionState = "connected" | "standby" | "needs_reauth";
export type AccountConnectionSource = "browser_profile" | "official_api";

export interface ConnectedAccountStats {
  publishedCount: number;
  queuedCount: number;
  pausedCount?: number;
  lastPublishedAt?: number;
}

export interface ConnectedAccountRecord {
  id: string;
  accountKey: string;
  providerAccountId: string;
  username: string;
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
  userDataDir?: string;
}

export interface ConnectedPlatformGroup {
  accountKey: string;
  platformNameZh: string;
  platformNameEn: string;
  homeUrl: string;
  iconPlatformId: string;
  accounts: ConnectedAccountRecord[];
}

export interface MergedAccountsSnapshot {
  revision: number;
  updatedAt: number;
  profiles: BrowserProfileSlotInfo[];
  records: ConnectedAccountRecord[];
  connectedPlatforms: ConnectedPlatformGroup[];
  /** Legacy 1-account-per-platform map for 100% backwards compatibility */
  accounts: Record<
    string,
    {
      provider: string;
      accountId: string;
      username: string;
      description?: string;
      profileUrl?: string;
      avatarUrl?: string;
      followerCount?: number;
    }
  >;
}

interface PersistedRegistryState {
  schema: "postpilot.connected-accounts/v1";
  revision: number;
  updatedAt: number;
  profiles: Record<
    string,
    {
      profileId: string;
      profileLabel: string;
      isDefault?: boolean;
      bridgeKeyTag?: string;
      userDataDir?: string;
      createdAt: number;
      lastSeenAt: number;
    }
  >;
  accounts: ConnectedAccountRecord[];
}

interface PendingBootToken {
  profileId: string;
  profileLabel: string;
  targetUrl: string;
  accountKey: string;
  expiresAt: number;
}

interface CoreMeta {
  accountKey: string;
  platformNameZh: string;
  platformNameEn: string;
  homeUrl: string;
  iconPlatformId: string;
}

const CORE_PLATFORMS: readonly CoreMeta[] = [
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
];

const CORE_META_BY_KEY = new Map<string, CoreMeta>(CORE_PLATFORMS.map((m) => [m.accountKey, m]));

export function normalizeAccountKey(raw: string): string {
  const s = String(raw || "")
    .trim()
    .toLowerCase();
  if (!s) return "";
  if (CORE_META_BY_KEY.has(s)) return s;
  const stripped = s.replace(/^(?:video|dynamic|article|podcast)_/, "");
  if (stripped === "wechat" || stripped === "wechat_mp" || stripped === "mp_weixin") return "weixin";
  if (stripped === "twitter") return "x";
  if (stripped === "xiaohongshu" || stripped === "xhs") return "rednote";
  if (stripped === "channels" || stripped === "weixin_channel") return "weixinchannel";
  return stripped;
}

export function getPlatformLoginUrl(accountKey: string): string {
  const normalized = normalizeAccountKey(accountKey);
  return CORE_META_BY_KEY.get(normalized)?.homeUrl ?? "https://www.google.com/";
}

export function sanitizeProfileId(raw: string): string {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return cleaned || "profile-default";
}

export function resolveProfileBrowserBinary(): string | null {
  const envBin = (process.env.POSTPILOT_PROFILE_BROWSER_BIN || process.env.CHROME_BIN || "").trim();
  if (envBin && existsSync(envBin)) return envBin;

  const candidates: string[] = [];
  const pwCache = join(homedir(), "Library/Caches/ms-playwright");
  if (existsSync(pwCache)) {
    try {
      const builds = readdirSync(pwCache)
        .filter((name) => name.startsWith("chromium-"))
        .sort()
        .reverse();
      for (const entry of builds) {
        candidates.push(
          join(
            pwCache,
            entry,
            "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
          ),
        );
      }
    } catch {
      // Ignore cache scan error
    }
  }
  candidates.push(
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    join(homedir(), ".local/share/lzc-ai-browser/chrome-mac/Chromium.app/Contents/MacOS/Chromium"),
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  );
  if (process.env.POSTPILOT_ALLOW_EGO_LITE === "1") {
    candidates.unshift("/Applications/ego lite.app/Contents/MacOS/ego lite");
  } else {
    candidates.push("/Applications/ego lite.app/Contents/MacOS/ego lite");
  }
  return candidates.find((p) => existsSync(p)) ?? null;
}

export interface ProbedAccountInput {
  provider?: string;
  accountId: string;
  username: string;
  description?: string;
  profileUrl?: string;
  avatarUrl?: string;
  followerCount?: number;
}

const STATE_RANK: Record<AccountConnectionState, number> = {
  connected: 0,
  standby: 1,
  needs_reauth: 2,
};

export class ConnectedAccountsRegistry {
  private loaded = false;
  private state: PersistedRegistryState = {
    schema: "postpilot.connected-accounts/v1",
    revision: 0,
    updatedAt: 0,
    profiles: {},
    accounts: [],
  };
  private bootTokens = new Map<string, PendingBootToken>();

  private registryFilePath(): string {
    return join(resolvePostPilotHome(), "connected-accounts.json");
  }

  private profilesRootDir(): string {
    return join(resolvePostPilotHome(), "account-profiles");
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = JSON.parse(await readFile(this.registryFilePath(), "utf8")) as Partial<PersistedRegistryState>;
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.accounts)) {
        this.state = {
          schema: "postpilot.connected-accounts/v1",
          revision: typeof parsed.revision === "number" ? parsed.revision : 0,
          updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
          profiles: parsed.profiles && typeof parsed.profiles === "object" ? parsed.profiles : {},
          accounts: parsed.accounts,
        };
      }
    } catch {
      // Fresh registry
    }
  }

  private async save(): Promise<void> {
    this.state.revision += 1;
    this.state.updatedAt = Date.now();
    const home = resolvePostPilotHome();
    await mkdir(home, { recursive: true, mode: 0o700 });
    const file = this.registryFilePath();
    await writeFile(file, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
    await chmod(file, 0o600).catch(() => undefined);
  }

  async resolveBrowserProfileSlot(input: {
    requestedProfileId?: string;
    requestedProfileLabel?: string;
    bridgeKeyTag: string;
    userAgent?: string;
  }): Promise<{ profileId: string; profileLabel: string; isDefault: boolean }> {
    await this.load();
    const reqId = sanitizeProfileId(input.requestedProfileId || "profile-default");
    const tag = String(input.bridgeKeyTag || "").trim();
    const now = Date.now();

    if (reqId !== "profile-default") {
      const existing = this.state.profiles[reqId];
      const label = input.requestedProfileLabel?.trim() || existing?.profileLabel || reqId;
      if (tag && existing && existing.bridgeKeyTag !== tag) {
        this.state.profiles[reqId] = { ...existing, bridgeKeyTag: tag, lastSeenAt: now };
        await this.save();
      }
      return { profileId: reqId, profileLabel: label, isDefault: Boolean(existing?.isDefault) };
    }

    // 1) Reuse durable slot already bound to this browser instance's bridge key tag
    if (tag) {
      for (const meta of Object.values(this.state.profiles)) {
        if (meta.bridgeKeyTag === tag) {
          return {
            profileId: meta.profileId,
            profileLabel: meta.profileLabel,
            isDefault: Boolean(meta.isDefault),
          };
        }
      }
    }

    // 2) First browser claims profile-default if unclaimed or legacy (no bridgeKeyTag yet)
    const defaultMeta = this.state.profiles["profile-default"];
    if (!defaultMeta || !defaultMeta.bridgeKeyTag) {
      const label = input.requestedProfileLabel?.trim() || defaultMeta?.profileLabel || "默认空间";
      this.state.profiles["profile-default"] = {
        profileId: "profile-default",
        profileLabel: label,
        isDefault: true,
        bridgeKeyTag: tag || undefined,
        userDataDir: defaultMeta?.userDataDir,
        createdAt: defaultMeta?.createdAt ?? now,
        lastSeenAt: now,
      };
      await this.save();
      return { profileId: "profile-default", profileLabel: label, isDefault: true };
    }

    // 3) Second+ concurrent browser (e.g., Chrome + ego lite) gets its own durable isolated slot
    const slotId = sanitizeProfileId(`browser-${tag.slice(0, 8) || randomBytes(4).toString("hex")}`);
    const existingSlot = this.state.profiles[slotId];
    const nextNumber = Math.max(2, Object.keys(this.state.profiles).length + 1);
    const ua = String(input.userAgent || "");
    const inferredLabel = /ego/i.test(ua) ? "ego 浏览器空间" : `浏览器空间 ${nextNumber}`;
    const label = existingSlot?.profileLabel || inferredLabel;
    this.state.profiles[slotId] = {
      profileId: slotId,
      profileLabel: label,
      isDefault: false,
      bridgeKeyTag: tag || existingSlot?.bridgeKeyTag,
      userDataDir: existingSlot?.userDataDir,
      createdAt: existingSlot?.createdAt ?? now,
      lastSeenAt: now,
    };
    await this.save();
    return { profileId: slotId, profileLabel: label, isDefault: false };
  }

  async getOnlineConnectedPlatformKeys(
    onlineProfileIds: readonly string[],
    wechatAccounts?: WeChatMpAccountSummary[],
  ): Promise<Set<string>> {
    await this.load();
    const onlineSet = new Set(onlineProfileIds.map((pid) => sanitizeProfileId(pid)));
    const keys = new Set<string>();
    for (const acct of this.state.accounts) {
      if (
        acct.source === "browser_profile" &&
        acct.state === "connected" &&
        onlineSet.has(sanitizeProfileId(acct.profileId))
      ) {
        keys.add(normalizeAccountKey(acct.accountKey));
      }
    }
    for (const wx of wechatAccounts ?? []) {
      if (!wx.lastError) keys.add("weixin");
    }
    return keys;
  }

  async resolvePreferredProfileForPlatform(
    platformName: string,
    onlineProfileIds: readonly string[],
  ): Promise<string | undefined> {
    await this.load();
    if (!onlineProfileIds.length) return undefined;
    const key = normalizeAccountKey(platformName);
    if (!key) return undefined;
    const onlineSet = new Set(onlineProfileIds.map((pid) => sanitizeProfileId(pid)));
    const candidates = this.state.accounts
      .filter(
        (acct) =>
          acct.source === "browser_profile" &&
          acct.accountKey === key &&
          acct.state === "connected" &&
          onlineSet.has(sanitizeProfileId(acct.profileId)),
      )
      .sort((a, b) => {
        if (a.isDefaultForPlatform !== b.isDefaultForPlatform) return a.isDefaultForPlatform ? -1 : 1;
        return b.lastVerifiedAt - a.lastVerifiedAt;
      });
    return candidates[0] ? sanitizeProfileId(candidates[0].profileId) : undefined;
  }

  async registerProfilePresence(
    profileId: string,
    profileLabel?: string,
    isDefault = false,
    bridgeKeyTag?: string,
  ): Promise<void> {
    await this.load();
    const pid = sanitizeProfileId(profileId);
    const now = Date.now();
    const existing = this.state.profiles[pid];
    const resolvedLabel =
      profileLabel?.trim() || existing?.profileLabel || (pid === "profile-default" ? "默认空间" : pid);
    const resolvedTag = bridgeKeyTag?.trim() || existing?.bridgeKeyTag;
    const changed =
      !existing ||
      existing.profileLabel !== resolvedLabel ||
      (isDefault && !existing.isDefault) ||
      existing.bridgeKeyTag !== resolvedTag;
    this.state.profiles[pid] = {
      profileId: pid,
      profileLabel: resolvedLabel,
      isDefault: existing?.isDefault || isDefault || pid === "profile-default",
      bridgeKeyTag: resolvedTag,
      userDataDir: existing?.userDataDir,
      createdAt: existing?.createdAt ?? now,
      lastSeenAt: now,
    };
    if (changed) {
      await this.save();
    }
  }

  async syncProfileProbedAccounts(input: {
    profileId: string;
    profileLabel?: string;
    probedAccounts: Record<string, ProbedAccountInput>;
    unconfirmedKeys?: string[];
  }): Promise<void> {
    await this.load();
    const pid = sanitizeProfileId(input.profileId);
    const now = Date.now();
    const existingProfile = this.state.profiles[pid];
    const profileLabel =
      input.profileLabel?.trim() || existingProfile?.profileLabel || (pid === "profile-default" ? "默认空间" : pid);

    this.state.profiles[pid] = {
      profileId: pid,
      profileLabel,
      isDefault: existingProfile?.isDefault || pid === "profile-default",
      bridgeKeyTag: existingProfile?.bridgeKeyTag,
      userDataDir: existingProfile?.userDataDir,
      createdAt: existingProfile?.createdAt ?? now,
      lastSeenAt: now,
    };

    const unconfirmed = new Set((input.unconfirmedKeys ?? []).map(normalizeAccountKey).filter(Boolean));
    const seenIdsForProfile = new Set<string>();

    for (const [rawKey, info] of Object.entries(input.probedAccounts || {})) {
      if (!info || typeof info !== "object") continue;
      const accountKey = normalizeAccountKey(rawKey || info.provider || "");
      const providerAccountId = String(info.accountId || "").trim();
      const username = String(info.username || "").trim();
      if (!accountKey || !providerAccountId || !username) continue;

      const id = `${accountKey}:${pid}:${providerAccountId}`;
      seenIdsForProfile.add(id);

      // Replace any previous account bound to the exact same (accountKey, profileId) if the user switched account in that slot,
      // and self-heal stale needs_reauth duplicates of the exact same providerAccountId left behind after cross-browser slot split
      this.state.accounts = this.state.accounts.filter(
        (existing) =>
          !(
            existing.source === "browser_profile" &&
            existing.accountKey === accountKey &&
            existing.id !== id &&
            (existing.profileId === pid ||
              (existing.providerAccountId === providerAccountId && existing.state === "needs_reauth"))
          ),
      );

      const idx = this.state.accounts.findIndex((a) => a.id === id);
      const prev = idx >= 0 ? this.state.accounts[idx] : undefined;
      const hasDefaultForKey = this.state.accounts.some(
        (a) => a.accountKey === accountKey && a.isDefaultForPlatform && a.id !== id,
      );
      const nextRecord: ConnectedAccountRecord = {
        id,
        accountKey,
        providerAccountId,
        username,
        handleOrNote: prev?.handleOrNote,
        avatarUrl: info.avatarUrl || prev?.avatarUrl,
        profileUrl: info.profileUrl || prev?.profileUrl,
        description: info.description ?? prev?.description,
        followerCount: typeof info.followerCount === "number" ? info.followerCount : prev?.followerCount,
        source: "browser_profile",
        profileId: pid,
        profileLabel,
        state: "connected",
        isDefaultForPlatform: prev?.isDefaultForPlatform ?? !hasDefaultForKey,
        lastVerifiedAt: now,
      };
      if (idx >= 0) {
        this.state.accounts[idx] = nextRecord;
      } else {
        this.state.accounts.push(nextRecord);
      }
    }

    // Mark previously connected accounts in this exact profile as needs_reauth when explicitly unconfirmed,
    // and prune migrated duplicate ghosts when another profile already holds the same account connected
    const staleDuplicateIds = new Set<string>();
    for (const account of this.state.accounts) {
      if (account.source !== "browser_profile" || account.profileId !== pid) continue;
      account.profileLabel = profileLabel;
      if (seenIdsForProfile.has(account.id)) continue;
      if (unconfirmed.has(account.accountKey)) {
        const connectedElsewhere = this.state.accounts.some(
          (other) =>
            other.source === "browser_profile" &&
            other.profileId !== pid &&
            other.accountKey === account.accountKey &&
            other.providerAccountId === account.providerAccountId &&
            other.state === "connected",
        );
        if (connectedElsewhere) {
          staleDuplicateIds.add(account.id);
        } else {
          account.state = "needs_reauth";
        }
      }
    }
    if (staleDuplicateIds.size > 0) {
      this.state.accounts = this.state.accounts.filter((a) => !staleDuplicateIds.has(a.id));
    }

    await this.save();
  }

  async markAccountNeedsReauth(input: { platform: string; accountId?: string; profileId?: string }): Promise<void> {
    await this.load();
    const key = normalizeAccountKey(input.platform);
    const pid = input.profileId ? sanitizeProfileId(input.profileId) : undefined;
    let mutated = false;
    for (const account of this.state.accounts) {
      if (account.source !== "browser_profile") continue;
      if (input.accountId && account.id === input.accountId) {
        account.state = "needs_reauth";
        mutated = true;
      } else if (!input.accountId && account.accountKey === key && (!pid || account.profileId === pid)) {
        account.state = "needs_reauth";
        mutated = true;
      }
    }
    if (mutated) {
      await this.save();
    }
  }

  async removeAccount(accountId: string): Promise<boolean> {
    await this.load();
    const before = this.state.accounts.length;
    this.state.accounts = this.state.accounts.filter((a) => a.id !== accountId);
    if (this.state.accounts.length === before) return false;
    await this.save();
    return true;
  }

  async setDefaultAccount(accountId: string): Promise<boolean> {
    await this.load();
    const target = this.state.accounts.find((a) => a.id === accountId);
    if (!target) return false;
    for (const acct of this.state.accounts) {
      if (acct.accountKey === target.accountKey) {
        acct.isDefaultForPlatform = acct.id === accountId;
      }
    }
    await this.save();
    return true;
  }

  async renameProfile(profileId: string, profileLabel: string): Promise<boolean> {
    if (typeof profileId !== "string" || !profileId.trim()) return false;
    await this.load();
    const pid = sanitizeProfileId(profileId);
    const cleanLabel = String(profileLabel || "")
      .trim()
      .slice(0, 40);
    if (!pid || !cleanLabel) return false;
    const now = Date.now();
    const existing = this.state.profiles[pid];
    this.state.profiles[pid] = {
      profileId: pid,
      profileLabel: cleanLabel,
      isDefault: existing?.isDefault ?? pid === "profile-default",
      ...(existing?.bridgeKeyTag ? { bridgeKeyTag: existing.bridgeKeyTag } : {}),
      ...(existing?.userDataDir ? { userDataDir: existing.userDataDir } : {}),
      createdAt: existing?.createdAt ?? now,
      lastSeenAt: existing?.lastSeenAt ?? now,
    };
    for (const acct of this.state.accounts) {
      if (acct.source === "browser_profile" && sanitizeProfileId(acct.profileId) === pid) {
        acct.profileLabel = cleanLabel;
      }
    }
    await this.save();
    return true;
  }

  async findAccountById(accountId: string): Promise<ConnectedAccountRecord | undefined> {
    await this.load();
    return this.state.accounts.find((a) => a.id === accountId);
  }

  async getProfileUserDataDir(profileId: string): Promise<string | undefined> {
    await this.load();
    const pid = sanitizeProfileId(profileId);
    const saved = this.state.profiles[pid]?.userDataDir;
    if (saved && existsSync(saved)) return saved;
    const candidate = join(this.profilesRootDir(), pid);
    return existsSync(candidate) ? candidate : undefined;
  }

  consumeBootToken(token: string): PendingBootToken | null {
    const now = Date.now();
    for (const [k, entry] of this.bootTokens.entries()) {
      if (entry.expiresAt <= now) this.bootTokens.delete(k);
    }
    const found = this.bootTokens.get(token);
    if (!found || found.expiresAt <= now) return null;
    return found;
  }

  async launchIsolatedProfileLogin(input: {
    accountKey: string;
    profileId?: string;
    profileLabel?: string;
    targetUrl?: string;
    bridgePort: number;
    extensionDir: string;
    backgroundOnly?: boolean;
  }): Promise<{
    ok: boolean;
    profileId: string;
    profileLabel: string;
    userDataDir: string;
    bootUrl: string;
    browserBinary?: string;
    error?: string;
  }> {
    await this.load();
    const accountKey = normalizeAccountKey(input.accountKey || "bilibili");
    const existingCount = Object.keys(this.state.profiles).length;
    const slotId = input.profileId
      ? sanitizeProfileId(input.profileId)
      : `slot-${Math.max(2, existingCount + 1)}-${randomBytes(2).toString("hex")}`;
    const existingProfile = this.state.profiles[slotId];
    const profileLabel =
      input.profileLabel?.trim() || existingProfile?.profileLabel || `账号空间 ${Math.max(2, existingCount + 1)}`;

    const userDataDir = existingProfile?.userDataDir || join(this.profilesRootDir(), slotId);
    await mkdir(userDataDir, { recursive: true, mode: 0o700 });

    const now = Date.now();
    this.state.profiles[slotId] = {
      profileId: slotId,
      profileLabel,
      isDefault: false,
      userDataDir,
      createdAt: existingProfile?.createdAt ?? now,
      lastSeenAt: existingProfile?.lastSeenAt ?? 0,
    };
    await this.save();

    const targetUrl = input.targetUrl?.trim() || getPlatformLoginUrl(accountKey);
    const bootToken = randomBytes(16).toString("hex");
    this.bootTokens.set(bootToken, {
      profileId: slotId,
      profileLabel,
      targetUrl,
      accountKey,
      expiresAt: now + 5 * 60_000,
    });
    const bootUrl = `http://127.0.0.1:${input.bridgePort}/v1/profile-boot?profileId=${encodeURIComponent(slotId)}&label=${encodeURIComponent(profileLabel)}&token=${encodeURIComponent(bootToken)}&target=${encodeURIComponent(targetUrl)}`;

    const browserBin = resolveProfileBrowserBinary();
    if (!browserBin) {
      return {
        ok: false,
        profileId: slotId,
        profileLabel,
        userDataDir,
        bootUrl,
        error: "NO_COMPATIBLE_BROWSER_FOUND",
      };
    }

    const args = [
      `--user-data-dir=${userDataDir}`,
      `--disable-extensions-except=${input.extensionDir}`,
      `--load-extension=${input.extensionDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      ...(input.backgroundOnly ? ["--no-startup-window"] : [bootUrl]),
    ];
    if (input.backgroundOnly) {
      args.push(bootUrl);
    }

    const child = spawn(browserBin, args, {
      detached: true,
      stdio: "ignore",
    });
    child.unref();

    return {
      ok: true,
      profileId: slotId,
      profileLabel,
      userDataDir,
      bootUrl,
      browserBinary: browserBin,
    };
  }

  async buildSnapshot(input: {
    activeSessions: Array<{ profileId: string; profileLabel: string; extensionId: string; lastContact: number }>;
    wechatAccounts?: WeChatMpAccountSummary[];
    perAccountStats?: Record<
      string,
      { publishedCount: number; queuedCount: number; pausedCount: number; lastPublishedAt: string | null }
    >;
    perPlatformStats?: Record<
      string,
      { publishedCount: number; queuedCount: number; pausedCount: number; lastPublishedAt?: number }
    >;
  }): Promise<MergedAccountsSnapshot> {
    await this.load();
    const activeByProfile = new Map(input.activeSessions.map((s) => [sanitizeProfileId(s.profileId), s]));

    const profilesMap = new Map<string, BrowserProfileSlotInfo>();
    for (const [pid, meta] of Object.entries(this.state.profiles)) {
      const live = activeByProfile.get(pid);
      profilesMap.set(pid, {
        profileId: pid,
        profileLabel: live?.profileLabel || meta.profileLabel,
        online: Boolean(live),
        isDefault: meta.isDefault,
        extensionId: live?.extensionId,
        lastContact: live?.lastContact ?? meta.lastSeenAt,
        userDataDir: meta.userDataDir,
      });
    }
    for (const [pid, live] of activeByProfile.entries()) {
      if (!profilesMap.has(pid)) {
        profilesMap.set(pid, {
          profileId: pid,
          profileLabel: live.profileLabel,
          online: true,
          isDefault: pid === "profile-default",
          extensionId: live.extensionId,
          lastContact: live.lastContact,
        });
      }
    }

    const mergedRecords: ConnectedAccountRecord[] = [];

    // 1) Browser profile accounts
    for (const raw of this.state.accounts) {
      if (raw.source !== "browser_profile") continue;
      const pid = sanitizeProfileId(raw.profileId);
      const live = activeByProfile.get(pid);
      const effectiveState: AccountConnectionState =
        raw.state === "needs_reauth" ? "needs_reauth" : live ? "connected" : "standby";
      const acctStat = input.perAccountStats?.[raw.id];
      const platFallback = raw.isDefaultForPlatform ? input.perPlatformStats?.[raw.accountKey] : undefined;
      const stats: ConnectedAccountStats | undefined = acctStat
        ? {
            publishedCount: acctStat.publishedCount,
            queuedCount: acctStat.queuedCount,
            pausedCount: acctStat.pausedCount,
            ...(acctStat.lastPublishedAt ? { lastPublishedAt: Date.parse(acctStat.lastPublishedAt) } : {}),
          }
        : platFallback
          ? {
              publishedCount: platFallback.publishedCount,
              queuedCount: platFallback.queuedCount,
              pausedCount: platFallback.pausedCount,
              lastPublishedAt: platFallback.lastPublishedAt,
            }
          : undefined;
      mergedRecords.push({
        ...raw,
        profileId: pid,
        profileLabel: live?.profileLabel || this.state.profiles[pid]?.profileLabel || raw.profileLabel,
        state: effectiveState,
        ...(stats ? { stats } : {}),
      });
    }

    // 2) Official WeChat Official Account API accounts (supports N multiple AppIDs)
    for (const wx of input.wechatAccounts ?? []) {
      const acctStat = input.perAccountStats?.[wx.id];
      mergedRecords.push({
        id: wx.id,
        accountKey: "weixin",
        providerAccountId: wx.appIdMasked || wx.id,
        username: wx.label,
        handleOrNote: wx.appIdMasked ? `${wx.appIdMasked} · 官方 API` : "官方 API",
        profileUrl: "https://mp.weixin.qq.com/",
        source: "official_api",
        profileId: "official-api",
        profileLabel: "官方 API",
        state: wx.lastError ? "needs_reauth" : "connected",
        isDefaultForPlatform: false,
        lastVerifiedAt: wx.verifiedAt ? Date.parse(wx.verifiedAt) : Date.parse(wx.updatedAt) || Date.now(),
        ...(acctStat
          ? {
              stats: {
                publishedCount: acctStat.publishedCount,
                queuedCount: acctStat.queuedCount,
                pausedCount: acctStat.pausedCount,
                ...(acctStat.lastPublishedAt ? { lastPublishedAt: Date.parse(acctStat.lastPublishedAt) } : {}),
              },
            }
          : {}),
      });
    }

    mergedRecords.sort((a, b) => {
      const stateDiff = (STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9);
      if (stateDiff !== 0) return stateDiff;
      if (a.isDefaultForPlatform !== b.isDefaultForPlatform) return a.isDefaultForPlatform ? -1 : 1;
      return b.lastVerifiedAt - a.lastVerifiedAt;
    });

    // Group by platform
    const byKey = new Map<string, ConnectedAccountRecord[]>();
    for (const rec of mergedRecords) {
      const list = byKey.get(rec.accountKey) ?? [];
      list.push(rec);
      byKey.set(rec.accountKey, list);
    }
    const connectedPlatforms: ConnectedPlatformGroup[] = [];
    const seen = new Set<string>();
    for (const meta of CORE_PLATFORMS) {
      const list = byKey.get(meta.accountKey);
      if (!list?.length) continue;
      seen.add(meta.accountKey);
      connectedPlatforms.push({
        accountKey: meta.accountKey,
        platformNameZh: meta.platformNameZh,
        platformNameEn: meta.platformNameEn,
        homeUrl: meta.homeUrl,
        iconPlatformId: meta.iconPlatformId,
        accounts: list,
      });
    }
    for (const [key, list] of byKey.entries()) {
      if (seen.has(key) || !list.length) continue;
      connectedPlatforms.push({
        accountKey: key,
        platformNameZh: key,
        platformNameEn: key,
        homeUrl: list[0]?.profileUrl || "",
        iconPlatformId: `DYNAMIC_${key.toUpperCase()}`,
        accounts: list,
      });
    }

    // Legacy 1-per-platform accounts map
    const legacyAccounts: MergedAccountsSnapshot["accounts"] = {};
    for (const group of connectedPlatforms) {
      const primary = group.accounts.find((a) => a.state === "connected") ?? group.accounts[0];
      if (!primary) continue;
      legacyAccounts[group.accountKey] = {
        provider: group.accountKey,
        accountId: primary.providerAccountId,
        username: primary.username,
        ...(primary.description ? { description: primary.description } : {}),
        ...(primary.profileUrl ? { profileUrl: primary.profileUrl } : {}),
        ...(primary.avatarUrl ? { avatarUrl: primary.avatarUrl } : {}),
        ...(typeof primary.followerCount === "number" ? { followerCount: primary.followerCount } : {}),
      };
    }

    return {
      revision: this.state.revision,
      updatedAt: this.state.updatedAt || Date.now(),
      profiles: [...profilesMap.values()].sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault))),
      records: mergedRecords,
      connectedPlatforms,
      accounts: legacyAccounts,
    };
  }
}
