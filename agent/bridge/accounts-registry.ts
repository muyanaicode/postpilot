// Authoritative local Multi-Account Connected Platforms Registry & Isolated Browser Profile Launcher.
// Sync-engine classification (per ~/.agents/rules/sync-engine.md §1):
//   Single-owner local machine LWW registry with monotonic revision persisted at ~/.postpilot/connected-accounts.json (0600).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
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
  groupId?: string;
  groupName?: string;
  lastVerifiedAt: number;
  stats?: ConnectedAccountStats;
}

export interface AccountGroupSummary {
  id: string;
  name: string;
  accountCount: number;
  platforms: string[];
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
  groups?: AccountGroupSummary[];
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

export function isLegacySyntheticBrowserSlot(raw: string): boolean {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase();
  return /^browser-[a-z0-9_-]+$/i.test(cleaned);
}

export function isAutomationBrowserUserAgent(userAgent?: string): boolean {
  return /\b(?:HeadlessChrome|ego[-_\s]?lite|ego[-_\s]?browser)\b/i.test(String(userAgent || ""));
}

export function resolveProfileBrowserBinary(): string | null {
  const envBin = (process.env.POSTPILOT_PROFILE_BROWSER_BIN || process.env.CHROME_BIN || "").trim();
  if (envBin && existsSync(envBin)) return envBin;

  const candidates: string[] = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  ];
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

  private normalizeLegacySyntheticSlots(): boolean {
    let mutated = false;
    const now = Date.now();
    const hasLegacyBrowserProfiles = Object.keys(this.state.profiles).some((pid) => isLegacySyntheticBrowserSlot(pid));
    const hasLegacyBrowserAccounts = this.state.accounts.some(
      (acct) => acct.source === "browser_profile" && isLegacySyntheticBrowserSlot(acct.profileId),
    );
    const existingDefault = this.state.profiles["profile-default"];
    const defaultLabel =
      existingDefault?.profileLabel &&
      existingDefault.profileLabel !== "默认空间" &&
      !isLegacySyntheticBrowserSlot(existingDefault.profileLabel)
        ? existingDefault.profileLabel
        : "默认浏览器";

    if (hasLegacyBrowserProfiles || hasLegacyBrowserAccounts) {
      mutated = true;
      for (const pid of Object.keys(this.state.profiles)) {
        if (isLegacySyntheticBrowserSlot(pid)) {
          delete this.state.profiles[pid];
        }
      }
      this.state.profiles["profile-default"] = {
        profileId: "profile-default",
        profileLabel: defaultLabel,
        isDefault: true,
        ...(existingDefault?.userDataDir ? { userDataDir: existingDefault.userDataDir } : {}),
        createdAt: existingDefault?.createdAt ?? now,
        lastSeenAt: Math.max(existingDefault?.lastSeenAt ?? 0, now),
      };

      const dedupedBrowser = new Map<string, ConnectedAccountRecord>();
      const preservedOther: ConnectedAccountRecord[] = [];
      for (const raw of this.state.accounts) {
        if (raw.source !== "browser_profile") {
          preservedOther.push(raw);
          continue;
        }
        const normalizedPid = isLegacySyntheticBrowserSlot(raw.profileId)
          ? "profile-default"
          : sanitizeProfileId(raw.profileId);
        const normalizedId =
          normalizedPid === "profile-default" ? `${raw.accountKey}:profile-default:${raw.providerAccountId}` : raw.id;
        const normalizedLabel =
          normalizedPid === "profile-default"
            ? defaultLabel
            : this.state.profiles[normalizedPid]?.profileLabel || raw.profileLabel;
        const candidate: ConnectedAccountRecord = {
          ...raw,
          id: normalizedId,
          profileId: normalizedPid,
          profileLabel: normalizedLabel,
        };
        const slotKey = `${candidate.accountKey}::${candidate.profileId}`;
        const prev = dedupedBrowser.get(slotKey);
        if (!prev) {
          dedupedBrowser.set(slotKey, candidate);
        } else {
          const prevRank = STATE_RANK[prev.state] ?? 9;
          const nextRank = STATE_RANK[candidate.state] ?? 9;
          if (nextRank < prevRank || (nextRank === prevRank && candidate.lastVerifiedAt > prev.lastVerifiedAt)) {
            dedupedBrowser.set(slotKey, {
              ...candidate,
              isDefaultForPlatform: Boolean(candidate.isDefaultForPlatform || prev.isDefaultForPlatform),
            });
          } else if (candidate.isDefaultForPlatform && !prev.isDefaultForPlatform) {
            dedupedBrowser.set(slotKey, { ...prev, isDefaultForPlatform: true });
          }
        }
      }

      const merged = [...dedupedBrowser.values(), ...preservedOther];
      const byAccountKey = new Map<string, ConnectedAccountRecord[]>();
      for (const rec of merged) {
        const list = byAccountKey.get(rec.accountKey) ?? [];
        list.push(rec);
        byAccountKey.set(rec.accountKey, list);
      }
      for (const list of byAccountKey.values()) {
        list.sort((a, b) => {
          const rankDiff = (STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9);
          if (rankDiff !== 0) return rankDiff;
          return b.lastVerifiedAt - a.lastVerifiedAt;
        });
        const existingDefaults = list.filter((r) => r.isDefaultForPlatform);
        if (existingDefaults.length !== 1 && list.length > 0) {
          for (let i = 0; i < list.length; i += 1) {
            list[i].isDefaultForPlatform = i === 0;
          }
        }
      }
      this.state.accounts = merged;
    }

    // Prune stale 0-account orphan never-connected profiles older than 30 minutes (e.g. abandoned test launches)
    if (this.pruneOrphanGhostSlotsInMemory(30 * 60_000).length > 0) {
      mutated = true;
    }

    return mutated;
  }

  private pruneOrphanGhostSlotsInMemory(minAgeMs = 0): string[] {
    const now = Date.now();
    const boundProfileIds = new Set(this.state.accounts.map((a) => sanitizeProfileId(a.profileId)));
    const removed: string[] = [];
    for (const [pid, meta] of Object.entries(this.state.profiles)) {
      if (pid === "profile-default" || meta.isDefault) continue;
      const neverConnected = !meta.lastSeenAt || meta.lastSeenAt === 0;
      const staleLegacySlot =
        pid.startsWith("slot-") && minAgeMs > 0 && Math.max(meta.createdAt || 0, meta.lastSeenAt || 0) > 0;
      if (boundProfileIds.has(pid)) continue;
      if (neverConnected && (minAgeMs <= 0 || !meta.createdAt || now - meta.createdAt > minAgeMs)) {
        delete this.state.profiles[pid];
        removed.push(pid);
      } else if (staleLegacySlot && now - Math.max(meta.createdAt || 0, meta.lastSeenAt || 0) > minAgeMs) {
        delete this.state.profiles[pid];
        removed.push(pid);
      }
    }
    return removed;
  }

  async pruneOrphanGhostSlots(options?: { minAgeMs?: number }): Promise<string[]> {
    await this.load();
    const removed = this.pruneOrphanGhostSlotsInMemory(options?.minAgeMs ?? 0);
    if (removed.length > 0) {
      await this.save();
    }
    return removed;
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
        if (this.normalizeLegacySyntheticSlots()) {
          await this.save();
        }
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
    const rawReqId = sanitizeProfileId(input.requestedProfileId || "profile-default");
    const reqId = isLegacySyntheticBrowserSlot(rawReqId) ? "profile-default" : rawReqId;
    const tag = String(input.bridgeKeyTag || "").trim();
    const now = Date.now();
    const existingDefault = this.state.profiles["profile-default"];
    const defaultLabel =
      existingDefault?.profileLabel && existingDefault.profileLabel !== "默认空间"
        ? existingDefault.profileLabel
        : input.requestedProfileLabel?.trim() && input.requestedProfileLabel.trim() !== "默认空间"
          ? input.requestedProfileLabel.trim()
          : "默认浏览器";

    // Never allow headless/test automation browsers (HeadlessChrome / ego-lite) to claim or split profile slots.
    if (isAutomationBrowserUserAgent(input.userAgent)) {
      return { profileId: "profile-default", profileLabel: defaultLabel, isDefault: true };
    }

    // Explicit isolated multi-account profile (e.g. user-created slot-2) keeps its own durable slot.
    if (reqId !== "profile-default") {
      const existing = this.state.profiles[reqId];
      const label = input.requestedProfileLabel?.trim() || existing?.profileLabel || reqId;
      if (tag && existing && existing.bridgeKeyTag !== tag) {
        this.state.profiles[reqId] = { ...existing, bridgeKeyTag: tag, lastSeenAt: now };
        await this.save();
      }
      return { profileId: reqId, profileLabel: label, isDefault: Boolean(existing?.isDefault) };
    }

    // Standard browsers (Google Chrome / Edge / Brave) ALWAYS resolve directly to unbound profile-default
    // without ever splitting into synthetic browser-* spaces.
    const changed =
      !existingDefault ||
      existingDefault.profileLabel !== defaultLabel ||
      existingDefault.isDefault !== true ||
      (tag && existingDefault.bridgeKeyTag !== tag);
    this.state.profiles["profile-default"] = {
      profileId: "profile-default",
      profileLabel: defaultLabel,
      isDefault: true,
      bridgeKeyTag: tag || existingDefault?.bridgeKeyTag,
      userDataDir: existingDefault?.userDataDir,
      createdAt: existingDefault?.createdAt ?? now,
      lastSeenAt: now,
    };
    if (changed) {
      await this.save();
    }
    return { profileId: "profile-default", profileLabel: defaultLabel, isDefault: true };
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
    userAgent?: string,
  ): Promise<void> {
    if (isAutomationBrowserUserAgent(userAgent)) return;
    await this.load();
    const rawPid = sanitizeProfileId(profileId);
    const pid = isLegacySyntheticBrowserSlot(rawPid) ? "profile-default" : rawPid;
    const now = Date.now();
    const existing = this.state.profiles[pid];
    const resolvedLabel =
      profileLabel?.trim() || existing?.profileLabel || (pid === "profile-default" ? "默认浏览器" : pid);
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
    indeterminateKeys?: string[];
    userAgent?: string;
  }): Promise<void> {
    if (isAutomationBrowserUserAgent(input.userAgent)) return;
    await this.load();
    const rawPid = sanitizeProfileId(input.profileId);
    const pid = isLegacySyntheticBrowserSlot(rawPid) ? "profile-default" : rawPid;
    const now = Date.now();
    const existingProfile = this.state.profiles[pid];
    const profileLabel =
      input.profileLabel?.trim() || existingProfile?.profileLabel || (pid === "profile-default" ? "默认浏览器" : pid);

    this.state.profiles[pid] = {
      profileId: pid,
      profileLabel,
      isDefault: existingProfile?.isDefault || pid === "profile-default",
      bridgeKeyTag: existingProfile?.bridgeKeyTag,
      userDataDir: existingProfile?.userDataDir,
      createdAt: existingProfile?.createdAt ?? now,
      lastSeenAt: now,
    };

    const indeterminate = new Set((input.indeterminateKeys ?? []).map(normalizeAccountKey).filter(Boolean));
    const unconfirmed = new Set(
      (input.unconfirmedKeys ?? []).map(normalizeAccountKey).filter((k) => Boolean(k) && !indeterminate.has(k)),
    );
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
        ...(prev?.groupId ? { groupId: prev.groupId } : {}),
        ...(prev?.groupName ? { groupName: prev.groupName } : {}),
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
    const rawPid = input.profileId ? sanitizeProfileId(input.profileId) : undefined;
    const pid = rawPid && isLegacySyntheticBrowserSlot(rawPid) ? "profile-default" : rawPid;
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

  async assignAccountGroup(input: {
    accountId: string;
    groupId: string | null;
    groupName?: string;
  }): Promise<{ updated: boolean; account?: ConnectedAccountRecord; groups: AccountGroupSummary[] }> {
    await this.load();
    const target = this.state.accounts.find((a) => a.id === input.accountId);
    if (!target) {
      return { updated: false, groups: await this.listAccountGroups() };
    }
    const rawGroupId = typeof input.groupId === "string" ? input.groupId.trim() : "";
    if (!rawGroupId) {
      target.groupId = undefined;
      target.groupName = undefined;
    } else {
      const cleanId = rawGroupId
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 48);
      if (!cleanId) {
        return { updated: false, groups: await this.listAccountGroups() };
      }
      const existingNamed = this.state.accounts.find((a) => a.groupId === cleanId && a.groupName)?.groupName;
      target.groupId = cleanId;
      target.groupName = input.groupName?.trim().slice(0, 64) || existingNamed || cleanId;
    }
    await this.save();
    return { updated: true, account: target, groups: await this.listAccountGroups() };
  }

  async listAccountGroups(): Promise<AccountGroupSummary[]> {
    await this.load();
    return this.summarizeGroups(this.state.accounts);
  }

  private summarizeGroups(records: readonly ConnectedAccountRecord[]): AccountGroupSummary[] {
    const map = new Map<string, { id: string; name: string; accountCount: number; platforms: Set<string> }>();
    for (const rec of records) {
      const gid = rec.groupId?.trim();
      if (!gid) continue;
      const entry = map.get(gid) ?? {
        id: gid,
        name: rec.groupName?.trim() || gid,
        accountCount: 0,
        platforms: new Set<string>(),
      };
      if (rec.groupName?.trim()) entry.name = rec.groupName.trim();
      entry.accountCount += 1;
      entry.platforms.add(rec.accountKey);
      map.set(gid, entry);
    }
    return [...map.values()]
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        accountCount: entry.accountCount,
        platforms: [...entry.platforms].sort(),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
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
    mode?: "reauth" | "isolated";
    bridgePort: number;
    extensionDir: string;
    backgroundOnly?: boolean;
  }): Promise<{
    ok: boolean;
    mode?: "isolated_profile" | "current_browser_tab";
    profileId: string;
    profileLabel: string;
    userDataDir?: string;
    bootUrl?: string;
    targetUrl?: string;
    browserBinary?: string;
    error?: string;
  }> {
    await this.load();
    const accountKey = normalizeAccountKey(input.accountKey || "bilibili");
    const targetUrl = input.targetUrl?.trim() || getPlatformLoginUrl(accountKey);
    const rawProfileId = input.profileId?.trim() || "";
    const sanitizedRequestedId = rawProfileId ? sanitizeProfileId(rawProfileId) : "";
    const normalizedRequestedId =
      sanitizedRequestedId && isLegacySyntheticBrowserSlot(sanitizedRequestedId)
        ? "profile-default"
        : sanitizedRequestedId;

    // Fail-closed guard: never allocate a blank slot-* dir or spawn isolated Chrome for default-browser reauth.
    if (
      normalizedRequestedId === "profile-default" ||
      (input.mode === "reauth" && (!normalizedRequestedId || normalizedRequestedId === "profile-default"))
    ) {
      return {
        ok: true,
        mode: "current_browser_tab",
        profileId: "profile-default",
        profileLabel: this.state.profiles["profile-default"]?.profileLabel || "默认浏览器",
        targetUrl,
      };
    }

    const existingCount = Object.keys(this.state.profiles).length;
    const slotId = normalizedRequestedId || `slot-${Math.max(2, existingCount + 1)}-${randomBytes(2).toString("hex")}`;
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
        mode: "isolated_profile",
        profileId: slotId,
        profileLabel,
        userDataDir,
        bootUrl,
        targetUrl,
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
      mode: "isolated_profile",
      profileId: slotId,
      profileLabel,
      userDataDir,
      bootUrl,
      targetUrl,
      browserBinary: browserBin,
    };
  }

  async buildSnapshot(input: {
    activeSessions: Array<{ profileId: string; profileLabel: string; extensionId: string; lastContact: number }>;
    wechatAccounts?: WeChatMpAccountSummary[];
    groupId?: string;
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

    const allGroups = this.summarizeGroups(mergedRecords);
    const filterGroup = input.groupId?.trim().toLowerCase();
    const visibleRecords = filterGroup
      ? mergedRecords.filter(
          (rec) => rec.groupId?.toLowerCase() === filterGroup || rec.groupName?.trim().toLowerCase() === filterGroup,
        )
      : mergedRecords;

    // Group by platform
    const byKey = new Map<string, ConnectedAccountRecord[]>();
    for (const rec of visibleRecords) {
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
      records: visibleRecords,
      connectedPlatforms,
      groups: allGroups,
      accounts: legacyAccounts,
    };
  }
}
