import type { AccountInfo } from "~sync/common";
import { probeOpenTabAccountFallback } from "./tab-probe-helper";

export async function getWeixinChannelAccountInfo(): Promise<AccountInfo | null> {
  try {
    const response = await fetch("https://channels.weixin.qq.com/cgi-bin/mmfinderassistant-bin/auth/auth_data", {
      method: "POST",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        timestamp: String(Date.now()),
        _log_finder_id: "",
        rawKeyBuff: null,
        pluginSessionId: null,
        scene: 7,
        reqScene: 7,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (response.ok) {
      const data = (await response.json().catch(() => null)) as {
        errCode?: number;
        data?: {
          finderUser?: {
            nickname?: string;
            uniqId?: string;
            finderUsername?: string;
            headImgUrl?: string;
            fansCount?: number;
          };
        };
      } | null;
      const user = data?.data?.finderUser;
      if (data?.errCode === 0 && user?.nickname) {
        return {
          provider: "weixinchannel",
          accountId: String(user.finderUsername || user.uniqId || user.nickname),
          username: String(user.nickname).trim(),
          avatarUrl: user.headImgUrl || undefined,
          profileUrl: "https://channels.weixin.qq.com/platform",
          followerCount: typeof user.fansCount === "number" ? user.fansCount : undefined,
          extraData: { uniqId: user.uniqId, finderUsername: user.finderUsername },
        };
      }
      if (typeof data?.errCode === "number" && data.errCode !== 0) {
        // Explicit server-side not-logged-in / session expired response
        return null;
      }
    }
  } catch {
    // Fall through to open-tab fallback
  }

  const fromTab = await probeOpenTabAccountFallback(["https://channels.weixin.qq.com/*"], () => {
    if (/\/login(?:\.html|[/?#]|$)/i.test(location.href)) return null;
    const findName = (root: Document | ShadowRoot): { name: string; avatar?: string } | null => {
      const nameEl =
        root.querySelector(".finder-nickname") ||
        root.querySelector(".account-info .name") ||
        root.querySelector("[class*='nickname']");
      const avatarEl = root.querySelector<HTMLImageElement>(
        ".finder-avatar img, .account-info img, img[class*='avatar']",
      );
      const text = nameEl?.textContent?.trim() || "";
      if (text && text.length <= 40 && !/登录|扫码/.test(text)) {
        return { name: text, avatar: avatarEl?.src || undefined };
      }
      for (const el of Array.from(root.querySelectorAll("*"))) {
        if (el.shadowRoot) {
          const found = findName(el.shadowRoot);
          if (found) return found;
        }
      }
      return null;
    };
    const found = findName(document);
    if (!found) return null;
    return {
      accountId: found.name,
      username: found.name,
      avatarUrl: found.avatar,
      profileUrl: "https://channels.weixin.qq.com/platform",
    };
  });
  if (fromTab) return { ...fromTab, provider: "weixinchannel" };
  return null;
}
