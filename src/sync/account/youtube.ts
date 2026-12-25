import type { AccountInfo } from "~sync/common";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
  probeSilentTabAccountDetailed,
} from "./tab-probe-helper";

const GENERIC_YOUTUBE_TITLES = /^(?:YouTube|YouTube Studio|Studio|Google|Sign in|Home|Dashboard|创作者工作室|工作室)$/i;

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

function extractYoutubeFromPage(): TabExtractedAccount {
  if (/accounts\.google\.com|\/signin|ServiceLogin/i.test(location.href)) {
    return { loggedOut: true };
  }
  const genericTitleRe = /^(?:YouTube|YouTube Studio|Studio|Google|Sign in|Home|Dashboard|创作者工作室|工作室)$/i;
  const html = document.documentElement?.innerHTML || "";
  const channelIdMatch =
    location.pathname.match(/\/channel\/(UC[a-zA-Z0-9_-]{20,})/) ||
    html.match(/"channelId"\s*:\s*"(UC[a-zA-Z0-9_-]{20,})"/) ||
    html.match(/"externalChannelId"\s*:\s*"(UC[a-zA-Z0-9_-]{20,})"/);
  const channelId = channelIdMatch?.[1] || "";

  let entityName =
    document.querySelector("#entity-name")?.textContent?.trim() ||
    document.querySelector("#channel-name")?.textContent?.trim() ||
    document.querySelector('[id*="channel-title"]')?.textContent?.trim() ||
    document.querySelector("ytd-topbar-menu-button-renderer img#img")?.getAttribute("alt")?.trim() ||
    "";
  if (entityName && genericTitleRe.test(entityName)) {
    entityName = "";
  }

  if (!entityName && channelId && location.hostname === "studio.youtube.com") {
    const idx = html.indexOf(channelId);
    const slice = idx >= 0 ? html.slice(Math.max(0, idx - 3000), idx + 3000) : html.slice(0, 60_000);
    const titleMatch =
      slice.match(/"channelTitle"\s*:\s*"((?:\\.|[^"\\]){1,60})"/) ||
      slice.match(/"title"\s*:\s*"((?:\\.|[^"\\]){1,60})"/);
    if (titleMatch?.[1]) {
      try {
        const decoded = JSON.parse(`"${titleMatch[1]}"`) as string;
        if (decoded && !genericTitleRe.test(decoded.trim())) {
          entityName = decoded.trim();
        }
      } catch {
        // Ignore unescaped string errors and keep polling DOM
      }
    }
  }

  if (!entityName) return null;

  const avatarEl = document.querySelector<HTMLImageElement>(
    "ytcp-navigation-drawer img#img, yt-img-shadow#avatar img, ytd-topbar-menu-button-renderer img#img",
  );
  const resolvedId = channelId || entityName;
  return {
    accountId: resolvedId,
    username: entityName,
    avatarUrl: avatarEl?.src || undefined,
    profileUrl: channelId ? `https://www.youtube.com/channel/${channelId}` : "https://studio.youtube.com/",
  };
}

function finalizeYoutubeAccount(found: AccountInfo, fallbackChannelId: string): AccountInfo {
  const id = /^UC[a-zA-Z0-9_-]{20,}$/.test(found.accountId) ? found.accountId : fallbackChannelId || found.accountId;
  return {
    ...found,
    provider: "youtube",
    accountId: id,
    profileUrl: /^UC[a-zA-Z0-9_-]{20,}$/.test(id)
      ? `https://www.youtube.com/channel/${id}`
      : found.profileUrl || "https://studio.youtube.com/",
  };
}

export async function getYoutubeAccountInfo(): Promise<AccountInfo | null> {
  let detectedChannelId = "";

  // Step 1: Open-tab first (instant when YouTube Studio / YouTube is already open)
  const openOutcome = await probeOpenTabAccountDetailed(
    ["https://studio.youtube.com/*", "https://www.youtube.com/*"],
    extractYoutubeFromPage,
  );
  if (openOutcome.status === "authenticated") return finalizeYoutubeAccount(openOutcome.account, detectedChannelId);
  if (openOutcome.status === "logged_out") return null;

  // Step 2: 0-tab fast fetch against YouTube Studio (redirects to /channel/UC... when logged in)
  try {
    const response = await fetch("https://studio.youtube.com/", {
      method: "GET",
      credentials: "include",
      redirect: "follow",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(4_500),
    });
    if (/accounts\.google\.com|\/signin|ServiceLogin/i.test(response.url)) {
      return null;
    }
    if (response.ok) {
      const html = await response.text();
      const channelIdMatch =
        response.url.match(/\/channel\/(UC[a-zA-Z0-9_-]{20,})/) ||
        html.match(/"channelId"\s*:\s*"(UC[a-zA-Z0-9_-]{20,})"/) ||
        html.match(/"externalChannelId"\s*:\s*"(UC[a-zA-Z0-9_-]{20,})"/);
      const channelId = channelIdMatch?.[1] || "";
      detectedChannelId = channelId;

      if (/"LOGGED_IN"\s*:\s*false/.test(html) && !channelId) {
        return null;
      }

      const idIndex = channelId ? html.indexOf(channelId) : -1;
      const nearby = idIndex >= 0 ? html.slice(Math.max(0, idIndex - 3000), idIndex + 3000) : "";
      const nameMatch =
        nearby.match(/"channelTitle"\s*:\s*"((?:\\.|[^"\\]){1,60})"/) ||
        html.match(/"accountName"\s*:\s*\{\s*"simpleText"\s*:\s*"((?:\\.|[^"\\])+)"/) ||
        nearby.match(/"title"\s*:\s*"((?:\\.|[^"\\]){1,60})"/);
      const rawName = nameMatch?.[1] ? unescapeJsonString(nameMatch[1]).trim() : "";
      const username = rawName && !GENERIC_YOUTUBE_TITLES.test(rawName) ? rawName : "";

      const avatarMatch =
        nearby.match(/(https:\/\/yt3\.ggpht\.com\/[^"\\\s]+)/) ||
        html.match(/"accountPhoto"\s*:\s*\{\s*"thumbnails"\s*:\s*\[\s*\{\s*"url"\s*:\s*"([^"]+)"/);

      if (channelId && username) {
        return {
          provider: "youtube",
          accountId: channelId,
          username,
          avatarUrl: avatarMatch?.[1] ? avatarMatch[1].replace(/\\u0026/g, "&") : undefined,
          profileUrl: `https://www.youtube.com/channel/${channelId}`,
          extraData: { channelId },
        };
      }
    }
  } catch {
    // Fall through to silent tab probe fallback
  }

  // Step 3: Silent unfocused background tab probe when logged in but Studio shell is CSR
  const silentOutcome = await probeSilentTabAccountDetailed("https://studio.youtube.com/", extractYoutubeFromPage, {
    initialDelayMs: 500,
    maxAttempts: 10,
    intervalMs: 500,
    timeoutMs: 11_000,
    probeWhileLoading: true,
  });
  if (silentOutcome.status === "authenticated") {
    return finalizeYoutubeAccount(silentOutcome.account, detectedChannelId);
  }
  if (silentOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("youtube", silentOutcome.reason);
}
