import type { AccountInfo } from "~sync/common";

export async function getWeiboAccountInfo(): Promise<AccountInfo | null> {
  // Primary: m.weibo.cn/api/config gives clean JSON login state + uid
  try {
    const configRes = await fetch("https://m.weibo.cn/api/config", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (configRes.ok) {
      const cfg = (await configRes.json().catch(() => null)) as {
        ok?: number;
        data?: { login?: boolean; uid?: string | number };
      } | null;
      if (cfg?.data?.login && cfg.data.uid) {
        const uid = String(cfg.data.uid);
        try {
          const infoRes = await fetch(`https://weibo.com/ajax/profile/info?uid=${encodeURIComponent(uid)}`, {
            method: "GET",
            credentials: "include",
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(10_000),
          });
          if (infoRes.ok) {
            const info = (await infoRes.json().catch(() => null)) as {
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
            } | null;
            const user = info?.data?.user;
            if (user?.screen_name) {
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
            }
          }
        } catch {
          // Fall through with uid fallback below
        }
        return {
          provider: "weibo",
          accountId: uid,
          username: `微博用户 ${uid}`,
          profileUrl: `https://weibo.com/u/${uid}`,
          extraData: { uid },
        };
      }
      if (cfg?.data && cfg.data.login === false) {
        return null;
      }
    }
  } catch {
    // Fall through to desktop HTML check
  }

  // Fallback: weibo.com HTML $CONFIG
  try {
    const res = await fetch("https://weibo.com/", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    if (/passport\.weibo|newlogin|login\.sina/i.test(res.url)) return null;
    const html = await res.text();
    const uid = html.match(/\$CONFIG\['uid'\]\s*=\s*'(\d+)'/)?.[1];
    const nick = html.match(/\$CONFIG\['nick'\]\s*=\s*'([^']+)'/)?.[1];
    if (uid && nick) {
      return {
        provider: "weibo",
        accountId: uid,
        username: nick.trim(),
        profileUrl: `https://weibo.com/u/${uid}`,
        extraData: { uid },
      };
    }
  } catch {
    // Ignore
  }
  return null;
}
