import type { AccountInfo } from "~sync/common";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountFallback,
  probeSilentTabAccountDetailed,
} from "./tab-probe-helper";

function extractWeixinChannelFromTab(): TabExtractedAccount {
  if (/\/login(?:\.html|[/?#]|$)/i.test(location.href)) return { loggedOut: true };
  const findName = (root: Document | ShadowRoot): { name: string; avatar?: string; sawLoginText: boolean } | null => {
    const nameEl =
      root.querySelector(".finder-nickname") ||
      root.querySelector(".account-info .name") ||
      root.querySelector("[class*='nickname']");
    const avatarEl = root.querySelector<HTMLImageElement>(
      ".finder-avatar img, .account-info img, img[class*='avatar']",
    );
    const text = nameEl?.textContent?.trim() || "";
    if (text && text.length <= 40 && !/登录|扫码/.test(text)) {
      return { name: text, avatar: avatarEl?.src || undefined, sawLoginText: false };
    }
    let sawLoginText = false;
    if (root.querySelector('iframe[src*="login"]')) {
      sawLoginText = true;
    }
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.shadowRoot) {
        const found = findName(el.shadowRoot);
        if (found?.name) return found;
        if (found?.sawLoginText) sawLoginText = true;
      }
    }
    if (!sawLoginText && root instanceof Document) {
      const bodyText = root.body?.innerText || "";
      if (/扫码登录|微信扫码登录/.test(bodyText)) sawLoginText = true;
    }
    return sawLoginText ? { name: "", sawLoginText: true } : null;
  };
  const found = findName(document);
  if (found?.name) {
    return {
      accountId: found.name,
      username: found.name,
      avatarUrl: found.avatar,
      profileUrl: "https://channels.weixin.qq.com/platform",
    };
  }
  if (found?.sawLoginText) return { loggedOut: true };
  return null;
}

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
      signal: AbortSignal.timeout(5_000),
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
      // If auth_data returns non-zero errCode from Service Worker context, fall through to
      // open-tab / silent-tab probe where /login redirects short-circuit with loggedOut: true.
    }
  } catch {
    // Fall through to open-tab / silent-tab fallback
  }

  const fromTab = await probeOpenTabAccountFallback(["https://channels.weixin.qq.com/*"], extractWeixinChannelFromTab);
  if (fromTab) return { ...fromTab, provider: "weixinchannel" };

  const silentOutcome = await probeSilentTabAccountDetailed(
    "https://channels.weixin.qq.com/platform",
    extractWeixinChannelFromTab,
    {
      initialDelayMs: 700,
      maxAttempts: 5,
      intervalMs: 600,
      timeoutMs: 7_500,
    },
  );
  if (silentOutcome.status === "authenticated") return { ...silentOutcome.account, provider: "weixinchannel" };
  if (silentOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("weixinchannel", silentOutcome.reason);
}
