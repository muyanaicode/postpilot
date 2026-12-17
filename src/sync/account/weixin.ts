import type { AccountInfo } from "~sync/common";
import { probeOpenTabAccountFallback } from "./tab-probe-helper";

function decodeEscaped(raw: string): string {
  return raw
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\"/g, '"')
    .replace(/&amp;/g, "&")
    .trim();
}

export async function getWeixinAccountInfo(): Promise<AccountInfo | null> {
  try {
    const response = await fetch("https://mp.weixin.qq.com/", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const html = await response.text();
      const tokenMatch =
        html.match(/t:\s*["'](\d+)["']/) || html.match(/["']&token=(\d+)["']/) || html.match(/[?&]token=(\d{6,})/);
      const nicknameMatch =
        html.match(/nick_name\s*:\s*["']([^"']+)["']/) || html.match(/nickname\s*:\s*["']([^"']+)["']/);
      const userNameMatch = html.match(/user_name\s*:\s*["']([^"']+)["']/);
      const headImgMatch = html.match(/head_img\s*:\s*["']([^"']+)["']/);

      const nickname = nicknameMatch?.[1] ? decodeEscaped(nicknameMatch[1]) : "";
      const accountId = userNameMatch?.[1] ? decodeEscaped(userNameMatch[1]) : nickname;
      if (tokenMatch?.[1] && nickname) {
        return {
          provider: "weixin",
          accountId,
          username: nickname,
          profileUrl: "https://mp.weixin.qq.com/",
          avatarUrl: headImgMatch?.[1] ? decodeEscaped(headImgMatch[1]) : undefined,
          extraData: { hasToken: true },
        };
      }
    }
  } catch {
    // Fall through to open-tab probe
  }

  const fromTab = await probeOpenTabAccountFallback(["https://mp.weixin.qq.com/*"], () => {
    if (!/[?&]token=\d+/.test(location.href)) return null;
    const nameEl =
      document.querySelector(".weui-desktop-account__nickname") ||
      document.querySelector(".account_name") ||
      document.querySelector("[class*='nickname']");
    const avatarEl = document.querySelector<HTMLImageElement>(
      ".weui-desktop-account__thumb img, .weui-desktop-account__avatar img",
    );
    const username = nameEl?.textContent?.trim() || "";
    if (!username) return null;
    return {
      accountId: username,
      username,
      avatarUrl: avatarEl?.src || undefined,
      profileUrl: "https://mp.weixin.qq.com/",
    };
  });
  if (fromTab) return { ...fromTab, provider: "weixin" };
  return null;
}
