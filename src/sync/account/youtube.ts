import type { AccountInfo } from "~sync/common";
import { probeOpenTabAccountFallback } from "./tab-probe-helper";

function unescapeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
  } catch {
    return raw
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\"/g, '"')
      .trim();
  }
}

export async function getYoutubeAccountInfo(): Promise<AccountInfo | null> {
  // Primary: YouTube account_advanced returns authenticated channel id + name when logged in
  try {
    const response = await fetch("https://www.youtube.com/account_advanced", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      if (/accounts\.google\.com/i.test(response.url)) {
        return null;
      }
      const html = await response.text();
      if (/"LOGGED_IN"\s*:\s*false/.test(html)) {
        return null;
      }
      const channelIdMatch =
        html.match(/"channelId"\s*:\s*"(UC[a-zA-Z0-9_-]{20,})"/) ||
        html.match(/"externalChannelId"\s*:\s*"(UC[a-zA-Z0-9_-]{20,})"/) ||
        html.match(/channel\/(UC[a-zA-Z0-9_-]{20,})/);
      const nameMatch =
        html.match(/"accountName"\s*:\s*\{\s*"simpleText"\s*:\s*"((?:\\.|[^"\\])+)"/) ||
        html.match(/"channelName"\s*:\s*"((?:\\.|[^"\\])+)"/) ||
        html.match(/"author"\s*:\s*"((?:\\.|[^"\\])+)"/);
      const handleMatch = html.match(/"channelHandle"\s*:\s*\{\s*"simpleText"\s*:\s*"(@[^"]+)"/);
      const avatarMatch = html.match(/"accountPhoto"\s*:\s*\{\s*"thumbnails"\s*:\s*\[\s*\{\s*"url"\s*:\s*"([^"]+)"/);

      const channelId = channelIdMatch?.[1] || "";
      const rawName = nameMatch?.[1] ? unescapeJsonString(nameMatch[1]) : "";
      const handle = handleMatch?.[1] || "";
      const username = rawName || handle;
      if (channelId && username) {
        return {
          provider: "youtube",
          accountId: channelId,
          username,
          description: handle || undefined,
          avatarUrl: avatarMatch?.[1] ? avatarMatch[1].replace(/\\u0026/g, "&") : undefined,
          profileUrl: `https://www.youtube.com/channel/${channelId}`,
          extraData: { channelId, handle },
        };
      }
    }
  } catch {
    // Fall through to open Studio tab probe
  }

  const fromTab = await probeOpenTabAccountFallback(
    ["https://studio.youtube.com/*", "https://www.youtube.com/*"],
    () => {
      if (/accounts\.google\.com/i.test(location.href)) return null;
      const channelIdMatch = location.pathname.match(/\/channel\/(UC[a-zA-Z0-9_-]{20,})/);
      const entityName =
        document.querySelector("#entity-name")?.textContent?.trim() ||
        document.querySelector("#channel-name")?.textContent?.trim() ||
        document.querySelector("ytd-topbar-menu-button-renderer img#img")?.getAttribute("alt")?.trim() ||
        "";
      const avatarEl = document.querySelector<HTMLImageElement>(
        "yt-img-shadow#avatar img, ytd-topbar-menu-button-renderer img#img",
      );
      if (!entityName && !channelIdMatch?.[1]) return null;
      const channelId = channelIdMatch?.[1] || entityName;
      return {
        accountId: channelId,
        username: entityName || channelId,
        avatarUrl: avatarEl?.src || undefined,
        profileUrl: channelIdMatch?.[1]
          ? `https://www.youtube.com/channel/${channelIdMatch[1]}`
          : "https://studio.youtube.com/",
      };
    },
  );
  if (fromTab) return { ...fromTab, provider: "youtube" };
  return null;
}
