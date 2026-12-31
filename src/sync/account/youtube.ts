import type { AccountInfo } from "~sync/common";
import { detectRiskSignal, getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

function extractYoutubeFromPage(): TabExtractedAccount {
  const bodyText = document.body?.innerText || "";
  if (
    /\/(?:checkpoint|challenge|suspended|disabled|locked)(?:[/?#]|$)/i.test(location.href) ||
    /your account has been (?:suspended|disabled)|temporarily locked|unusual activity|confirm your identity|账号受限|暂时停用|永久禁用|安全验证/i.test(
      bodyText,
    )
  ) {
    return { loggedOut: true, riskReason: "youtube_checkpoint_or_suspended" };
  }
  if (/accounts\.google\.com|\/signin|ServiceLogin/i.test(location.href)) {
    return { loggedOut: true };
  }
  // Never scrape watched video creators on www.youtube.com (watch-page uploader DOM is not the signed-in owner).
  if (location.hostname !== "studio.youtube.com") {
    const hasSignedInAvatar = Boolean(
      document.querySelector("button#avatar-btn, ytd-topbar-menu-button-renderer img#img"),
    );
    const hasSignInLink = Boolean(
      document.querySelector(
        'a[href*="accounts.google.com/ServiceLogin"], ytd-button-renderer a[href*="/ServiceLogin"]',
      ),
    );
    if (!hasSignedInAvatar && hasSignInLink) {
      return { loggedOut: true };
    }
    return null;
  }
  const genericTitleRe = /^(?:YouTube|YouTube Studio|Studio|Google|Sign in|Home|Dashboard|创作者工作室|工作室)$/i;
  const html = document.documentElement?.innerHTML || "";
  const channelIdMatch =
    location.pathname.match(/\/channel\/(UC[a-zA-Z0-9_-]{20,})/) ||
    html.match(/"channelId"\s*:\s*"(UC[a-zA-Z0-9_-]{20,})"/) ||
    html.match(/"externalChannelId"\s*:\s*"(UC[a-zA-Z0-9_-]{20,})"/);
  const channelId = channelIdMatch?.[1] || "";

  let entityName = (
    document.querySelector("ytcp-navigation-drawer #entity-name")?.textContent ||
    document.querySelector("#entity-name")?.textContent ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
  if (entityName && genericTitleRe.test(entityName)) {
    entityName = "";
  }

  if (!entityName && channelId) {
    const idx = html.indexOf(channelId);
    const slice = idx >= 0 ? html.slice(Math.max(0, idx - 3000), idx + 3000) : html.slice(0, 60_000);
    const titleMatch =
      slice.match(/"channelTitle"\s*:\s*"((?:\\.|[^"\\]){1,60})"/) ||
      slice.match(/"title"\s*:\s*"((?:\\.|[^"\\]){1,60})"/);
    if (titleMatch?.[1]) {
      try {
        const decoded = JSON.parse(`"${titleMatch[1]}"`) as string;
        const normalized = decoded.replace(/\s+/g, " ").trim();
        if (normalized && !genericTitleRe.test(normalized)) {
          entityName = normalized;
        }
      } catch {
        // Ignore unescaped string errors and keep polling DOM
      }
    }
  }

  if (!entityName) return null;

  const avatarEl = document.querySelector<HTMLImageElement>("ytcp-navigation-drawer img#img, #avatar-btn img");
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
  const cooldown = await getPlatformRiskCooldown("youtube");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("youtube", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open YouTube Studio / YouTube tab. Zero SW fetches, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(
    ["https://studio.youtube.com/*", "https://www.youtube.com/*"],
    extractYoutubeFromPage,
  );
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("youtube", openOutcome.reason, { manualResetOnly: true });
    return null;
  }
  if (openOutcome.status === "authenticated") {
    const risk = detectRiskSignal(openOutcome.account.profileUrl || "", openOutcome.account.description);
    if (risk) {
      await tripPlatformRiskCooldown("youtube", risk, { manualResetOnly: true });
      return null;
    }
    return finalizeYoutubeAccount(openOutcome.account, "");
  }
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("youtube", openOutcome.reason || "strict_passive_only_no_open_tab");
}
