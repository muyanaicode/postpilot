import type { AccountInfo } from "~sync/common";
import { detectRiskSignal, getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

async function extractTiktokFromTab(): Promise<TabExtractedAccount> {
  const bodyText = document.body?.innerText || "";
  if (
    /\/(?:checkpoint|challenge|suspended|disabled|locked|security\/check)(?:[/?#]|$)/i.test(location.href) ||
    /your account has been (?:suspended|banned|disabled)|temporarily locked|unusual activity|confirm your identity|账号受限|暂时停用|永久禁用|封禁|安全验证/i.test(
      bodyText,
    )
  ) {
    return { loggedOut: true, riskReason: "tiktok_checkpoint_or_suspended" };
  }
  if (/\/login(?:[/?#]|$)/i.test(location.pathname) || document.querySelector('input[type="password"]')) {
    return { loggedOut: true };
  }

  const profileLink = document.querySelector<HTMLAnchorElement>('a[data-e2e="nav-profile"][href*="/@"]');
  const hrefMatch = (profileLink?.getAttribute("href") || "").match(/\/@([A-Za-z0-9._]{2,40})/);
  if (hrefMatch?.[1]) {
    const handle = hrefMatch[1];
    const avatar =
      document.querySelector<HTMLImageElement>('[data-e2e="profile-icon"] img, header img[class*="avatar"]')?.src ||
      undefined;
    return {
      accountId: handle,
      username: handle,
      avatarUrl: avatar?.startsWith("http") ? avatar : undefined,
      profileUrl: `https://www.tiktok.com/@${handle}`,
    };
  }

  const readHydrationHtml = (html: string): TabExtractedAccount => {
    const secUid = html.match(/"secUid"\s*:\s*"([^"]{8,120})"/)?.[1];
    const uniqueId = html.match(/"uniqueId"\s*:\s*"([A-Za-z0-9._]{2,40})"/)?.[1];
    if (!uniqueId) return null;
    const signature = html.match(/"signature"\s*:\s*"((?:\\.|[^"\\]){0,300})"/)?.[1];
    const avatarMatch = html.match(/"avatarThumb"\s*:\s*"(https?:[^"]+)"/)?.[1];
    let description: string | undefined;
    if (signature) {
      try {
        description = JSON.parse(`"${signature}"`);
      } catch {
        description = signature;
      }
    }
    return {
      accountId: secUid || uniqueId,
      username: uniqueId,
      description,
      avatarUrl: avatarMatch ? avatarMatch.replace(/\\u002F/g, "/") : undefined,
      profileUrl: `https://www.tiktok.com/@${uniqueId}`,
    };
  };

  for (const scriptId of ["__UNIVERSAL_DATA_FOR_REHYDRATION__", "SIGI_STATE"]) {
    const el = document.getElementById(scriptId);
    if (!el?.textContent) continue;
    const found = readHydrationHtml(el.textContent);
    if (found) return found;
  }

  // Strictly same-origin read-only HTML check with bounded timeout (no private API endpoints).
  try {
    const res = await fetch(location.href, {
      method: "GET",
      credentials: "same-origin",
      signal: AbortSignal.timeout(8_000),
    });
    if (/\/(?:checkpoint|challenge|suspended|disabled|locked)(?:[/?#]|$)/i.test(res.url)) {
      return { loggedOut: true, riskReason: "tiktok_checkpoint_or_suspended" };
    }
    if (res.ok) {
      const html = await res.text();
      return readHydrationHtml(html);
    }
  } catch {
    // Indeterminate when passive reload fetch times out
  }
  return null;
}

export async function getTiktokAccountInfo(): Promise<AccountInfo | null> {
  const cooldown = await getPlatformRiskCooldown("tiktok");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("tiktok", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open TikTok tab. Zero private API calls, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(["https://www.tiktok.com/*"], extractTiktokFromTab);
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("tiktok", openOutcome.reason, { manualResetOnly: true });
    return null;
  }
  if (openOutcome.status === "authenticated") {
    const risk = detectRiskSignal(openOutcome.account.profileUrl || "", openOutcome.account.description);
    if (risk) {
      await tripPlatformRiskCooldown("tiktok", risk, { manualResetOnly: true });
      return null;
    }
    return { ...openOutcome.account, provider: "tiktok" };
  }
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("tiktok", openOutcome.reason || "strict_passive_only_no_open_tab");
}
