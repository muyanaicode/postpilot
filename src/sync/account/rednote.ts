import type { AccountInfo } from "~sync/common";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountFallback,
  probeSilentTabAccountDetailed,
} from "./tab-probe-helper";

function extractRednoteCreatorFromPage(): TabExtractedAccount {
  const bodyTxt = document.body?.innerText || "";
  if (/\/login/i.test(location.href) || /短信登录|扫码登录|手机号登录/.test(bodyTxt)) {
    return { loggedOut: true };
  }

  // Only trust creator localStorage after creator navigation actually rendered (avoid stale cache on 401 redirect)
  if (!/发布笔记|发布视频|内容管理|数据看板/.test(bodyTxt)) {
    return null;
  }

  let accountId = "";
  let username = "";
  let avatarUrl: string | undefined;
  let description: string | undefined;

  for (const storageKey of ["USER_INFO_FOR_BIZ", "USER_INFO"]) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const userObj =
        parsed.userInfo && typeof parsed.userInfo === "object" ? (parsed.userInfo as Record<string, unknown>) : parsed;
      const nameCandidate = String(userObj.userName || userObj.nickname || userObj.name || "").trim();
      const idCandidate = String(userObj.userId || userObj.user_id || userObj.redId || userObj.id || "").trim();
      if (nameCandidate) {
        username = nameCandidate;
        accountId = idCandidate || nameCandidate;
        avatarUrl =
          typeof userObj.userAvatar === "string"
            ? userObj.userAvatar
            : typeof userObj.avatar === "string"
              ? userObj.avatar
              : typeof userObj.images === "string"
                ? userObj.images
                : undefined;
        description =
          typeof userObj.userDesc === "string"
            ? userObj.userDesc
            : typeof userObj.desc === "string"
              ? userObj.desc
              : undefined;
        break;
      }
    } catch {
      // Ignore malformed storage entry
    }
  }

  if (!username) {
    const domName =
      document.querySelector("[class*='user-name']")?.textContent?.trim() ||
      document.querySelector("[class*='account-name']")?.textContent?.trim() ||
      document.querySelector(".name-box")?.textContent?.trim() ||
      "";
    if (domName && !/登录|注册/.test(domName)) {
      username = domName;
      accountId = domName;
    }
  }

  if (!username || !accountId) return null;
  return {
    accountId,
    username,
    avatarUrl,
    description,
    profileUrl:
      accountId && accountId !== username
        ? `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(accountId)}`
        : "https://creator.xiaohongshu.com/new/home",
  };
}

export async function getRednoteAccountInfo(): Promise<AccountInfo | null> {
  // Step 1: Creator Center Galaxy user info API (fast 0-tab check; 401/403 short-circuits cleanly)
  try {
    const res = await fetch("https://creator.xiaohongshu.com/api/galaxy/user/info", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (res.status === 401 || res.status === 403) {
      return null;
    }
    if (res.ok) {
      const json = (await res.json().catch(() => null)) as {
        code?: number;
        success?: boolean;
        msg?: string;
        message?: string;
        data?: Record<string, unknown>;
        result?: { code?: number; data?: Record<string, unknown> };
      } | null;
      if (
        json?.code === 401 ||
        json?.code === -100 ||
        json?.result?.code === 401 ||
        (json?.success === false && /登录|login|401|未授权/i.test(String(json?.msg || json?.message || "")))
      ) {
        return null;
      }
      const u = json?.data || json?.result?.data;
      if (u && typeof u === "object") {
        const username = String(u.userName || u.nickname || u.name || "").trim();
        const rawUserId = String(u.userId || u.user_id || "").trim();
        const accountId = String(rawUserId || u.redId || u.id || username).trim();
        if (username && accountId) {
          return {
            provider: "rednote",
            accountId,
            username,
            avatarUrl:
              typeof u.userAvatar === "string"
                ? u.userAvatar
                : typeof u.avatar === "string"
                  ? u.avatar
                  : typeof u.images === "string"
                    ? u.images
                    : undefined,
            description: typeof u.userDesc === "string" ? u.userDesc : typeof u.desc === "string" ? u.desc : undefined,
            profileUrl: rawUserId
              ? `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(rawUserId)}`
              : "https://creator.xiaohongshu.com/new/home",
            extraData: { redId: u.redId, userId: rawUserId || accountId },
          };
        }
      }
    }
  } catch {
    // Fall through to tab probe fallbacks
  }

  // Step 2: Existing open RedNote Creator tab
  const fromOpenTab = await probeOpenTabAccountFallback(
    ["https://creator.xiaohongshu.com/*"],
    extractRednoteCreatorFromPage,
  );
  if (fromOpenTab) return { ...fromOpenTab, provider: "rednote" };

  // Step 3: Silent unfocused background tab probe on creator.xiaohongshu.com/new/home
  const silentOutcome = await probeSilentTabAccountDetailed(
    "https://creator.xiaohongshu.com/new/home",
    extractRednoteCreatorFromPage,
    {
      initialDelayMs: 1200,
      maxAttempts: 5,
      intervalMs: 500,
      timeoutMs: 9_500,
    },
  );
  if (silentOutcome.status === "authenticated") return { ...silentOutcome.account, provider: "rednote" };
  if (silentOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("rednote", silentOutcome.reason);
}
