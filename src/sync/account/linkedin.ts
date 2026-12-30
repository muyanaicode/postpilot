import type { AccountInfo } from "~sync/common";
import { getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

export const LINKEDIN_PUBLISH_URL = "https://www.linkedin.com/feed/?shareActive=true";

function extractLinkedinFromPage(): TabExtractedAccount {
  if (/\/(?:checkpoint|authwall)(?:[/?#]|$)/i.test(location.href)) {
    return { loggedOut: true, riskReason: "linkedin_checkpoint_or_authwall" };
  }
  if (
    /\/(?:login|uas\/login|signup)/i.test(location.href) ||
    document.querySelector('input[name="session_key"], form.login__form')
  ) {
    return { loggedOut: true };
  }

  // Strictly passive DOM read only (zero internal API fetches or background HTTP requests).
  const profileLink = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/in/"]')).find((a) =>
    /\/in\/([^/?#]+)/.test(a.getAttribute("href") || ""),
  );
  const slugMatch = (profileLink?.getAttribute("href") || "").match(/\/in\/([^/?#]+)/);
  const slug = slugMatch?.[1] ? decodeURIComponent(slugMatch[1]) : "";
  const domName =
    document.querySelector(".profile-card-name")?.textContent?.trim() ||
    document.querySelector(".t-16.t-black.t-bold")?.textContent?.trim() ||
    document.querySelector<HTMLImageElement>("img.global-nav__me-photo")?.getAttribute("alt")?.trim() ||
    "";
  const avatarEl = document.querySelector<HTMLImageElement>(
    "img.global-nav__me-photo, img.profile-card-profile-picture",
  );
  const username = domName || slug;
  const accountId = slug || domName;
  if (!username || !accountId) return null;
  return {
    accountId,
    username,
    avatarUrl: avatarEl?.src || undefined,
    profileUrl: slug ? `https://www.linkedin.com/in/${encodeURIComponent(slug)}/` : "https://www.linkedin.com/feed/",
  };
}

export async function getLinkedinAccountInfo(): Promise<AccountInfo | null> {
  const cooldown = await getPlatformRiskCooldown("linkedin");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("linkedin", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open LinkedIn tab. Zero SW fetches, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(["https://www.linkedin.com/*"], extractLinkedinFromPage);
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("linkedin", openOutcome.reason);
    return null;
  }
  if (openOutcome.status === "authenticated") return { ...openOutcome.account, provider: "linkedin" };
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("linkedin", "strict_passive_only_no_open_tab");
}
