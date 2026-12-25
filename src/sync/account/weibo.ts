import type { AccountInfo } from "~sync/common";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountFallback,
  probeSilentTabAccountDetailed,
} from "./tab-probe-helper";

interface WeiboProfileApiResponse {
  data?: {
    user?: {
      idstr?: string;
      screen_name?: string;
      profile_image_url?: string;
      avatar_hd?: string;
      description?: string;
      followers_count?: number;
    };
  };
}

async function fetchWeiboProfileByUid(uid: string): Promise<AccountInfo | null> {
  try {
    const infoRes = await fetch(`https://weibo.com/ajax/profile/info?uid=${encodeURIComponent(uid)}`, {
      method: "GET",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!infoRes.ok) return null;
    const info = (await infoRes.json().catch(() => null)) as WeiboProfileApiResponse | null;
    const user = info?.data?.user;
    if (!user?.screen_name) return null;
    return {
      provider: "weibo",
      accountId: String(user.idstr || uid),
      username: String(user.screen_name).trim(),
      description: user.description || undefined,
      avatarUrl: user.avatar_hd || user.profile_image_url || undefined,
      profileUrl: `https://weibo.com/u/${uid}`,
      followerCount: typeof user.followers_count === "number" ? user.followers_count : undefined,
      extraData: { uid },
    };
  } catch {
    return null;
  }
}

async function extractWeiboFromTab(): Promise<TabExtractedAccount> {
  if (/passport\.weibo|newlogin|login\.sina/i.test(location.href)) {
    return { loggedOut: true };
  }
  const win = window as unknown as {
    $CONFIG?: { uid?: string | number | null; nick?: string | null };
  };
  let uid = win.$CONFIG?.uid ? String(win.$CONFIG.uid).trim() : "";
  if (!/^\d{5,}$/.test(uid)) {
    const profileLink = document.querySelector<HTMLAnchorElement>('a[href*="/u/"]');
    const linkMatch = profileLink?.getAttribute("href")?.match(/\/u\/(\d{5,})/);
    if (linkMatch?.[1]) uid = linkMatch[1];
  }
  if (!/^\d{5,}$/.test(uid)) {
    const html = document.documentElement?.innerHTML || "";
    uid = html.match(/\$CONFIG\['uid'\]\s*=\s*'(\d{5,})'/)?.[1] || html.match(/"idstr"\s*:\s*"(\d{5,})"/)?.[1] || "";
  }

  if (/^\d{5,}$/.test(uid)) {
    try {
      const res = await fetch(`/ajax/profile/info?uid=${encodeURIComponent(uid)}`, {
        method: "GET",
        credentials: "include",
        headers: {
          Accept: "application/json",
          "X-Requested-With": "XMLHttpRequest",
        },
      });
      if (res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          data?: {
            user?: {
              idstr?: string;
              screen_name?: string;
              avatar_hd?: string;
              profile_image_url?: string;
              description?: string;
            };
          };
        } | null;
        const user = payload?.data?.user;
        if (user?.screen_name) {
          return {
            accountId: String(user.idstr || uid),
            username: String(user.screen_name).trim(),
            avatarUrl: user.avatar_hd || user.profile_image_url || undefined,
            profileUrl: `https://weibo.com/u/${uid}`,
            description: user.description || undefined,
          };
        }
      }
    } catch {
      // Fall back to $CONFIG nick / uid below
    }
    const nick = typeof win.$CONFIG?.nick === "string" ? win.$CONFIG.nick.trim() : "";
    return {
      accountId: uid,
      username: nick || `微博用户 ${uid}`,
      profileUrl: `https://weibo.com/u/${uid}`,
    };
  }

  const hasLoginPrompt = Boolean(
    document.querySelector('a[href*="passport.weibo"], [class*="LoginBtn"], [class*="login_btn"]'),
  );
  const hasSubCookie = /(?:^|;\s*)SUB=/.test(document.cookie || "");
  if (hasLoginPrompt && !hasSubCookie) {
    return { loggedOut: true };
  }
  return null;
}

export async function getWeiboAccountInfo(): Promise<AccountInfo | null> {
  // 1) m.weibo.cn/api/config gives fast JSON uid when mobile cookies are synced.
  //    Do NOT abort early on login === false because desktop weibo.com holds independent SUB cookies.
  try {
    const configRes = await fetch("https://m.weibo.cn/api/config", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (configRes.ok) {
      const cfg = (await configRes.json().catch(() => null)) as {
        ok?: number;
        data?: { login?: boolean; uid?: string | number };
      } | null;
      if (cfg?.data?.login && cfg.data.uid) {
        const uid = String(cfg.data.uid).trim();
        const profile = await fetchWeiboProfileByUid(uid);
        if (profile) return profile;
        return {
          provider: "weibo",
          accountId: uid,
          username: `微博用户 ${uid}`,
          profileUrl: `https://weibo.com/u/${uid}`,
          extraData: { uid },
        };
      }
    }
  } catch {
    // Continue to desktop weibo.com check
  }

  // 2) Desktop weibo.com HTML $CONFIG / embedded uid + /ajax/profile/info lookup
  try {
    const res = await fetch("https://weibo.com/", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok && !/passport\.weibo|newlogin|login\.sina/i.test(res.url)) {
      const html = await res.text();
      const uid =
        html.match(/\$CONFIG\['uid'\]\s*=\s*'(\d{5,})'/)?.[1] ||
        html.match(/"idstr"\s*:\s*"(\d{5,})"/)?.[1] ||
        html.match(/"uid"\s*:\s*"?(\d{5,})"?/)?.[1];
      const nick = html.match(/\$CONFIG\['nick'\]\s*=\s*'([^']+)'/)?.[1]?.trim();
      if (uid) {
        const profile = await fetchWeiboProfileByUid(uid);
        if (profile) return profile;
        if (nick) {
          return {
            provider: "weibo",
            accountId: uid,
            username: nick,
            profileUrl: `https://weibo.com/u/${uid}`,
            extraData: { uid },
          };
        }
      }
    }
  } catch {
    // Continue to tab fallback
  }

  // 3) Reuse open Weibo tab or open a silent unfocused background tab for V7 hydration
  const openTab = await probeOpenTabAccountFallback(
    ["https://weibo.com/*", "https://www.weibo.com/*", "https://m.weibo.cn/*"],
    extractWeiboFromTab,
  );
  if (openTab) return { ...openTab, provider: "weibo" };

  const silentOutcome = await probeSilentTabAccountDetailed("https://weibo.com/", extractWeiboFromTab, {
    initialDelayMs: 700,
    maxAttempts: 6,
    intervalMs: 550,
    timeoutMs: 10_000,
  });
  if (silentOutcome.status === "authenticated") return { ...silentOutcome.account, provider: "weibo" };
  if (silentOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("weibo", silentOutcome.reason);
}
