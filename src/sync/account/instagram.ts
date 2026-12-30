import type { AccountInfo } from "~sync/common";
import { getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

async function extractInstagramFromTab(): Promise<TabExtractedAccount> {
  const bodyText = document.body?.innerText || "";
  if (
    /\/accounts\/suspended|\/challenge|\/checkpoint|\/disabled/i.test(location.pathname) ||
    /we suspended your account|your account has been disabled|暂时停用|永久禁用|违反.{0,12}规则/i.test(bodyText)
  ) {
    return { loggedOut: true, riskReason: "instagram_checkpoint_or_suspended" };
  }
  if (/\/accounts\/login/i.test(location.pathname)) {
    return { loggedOut: true };
  }
  const dsUserId = document.cookie.match(/(?:^|;\s*)ds_user_id=(\d{4,})/)?.[1] || "";
  if (document.querySelector('input[name="username"][type="text"], input[name="password"]') && !dsUserId) {
    return { loggedOut: true };
  }

  const reserved = new Set([
    "",
    "instagram",
    "explore",
    "reels",
    "direct",
    "accounts",
    "stories",
    "p",
    "tv",
    "about",
    "legal",
    "developer",
    "lite",
    "nametag",
    "session",
    "challenge",
    "notifications",
    "create",
    "privacy",
    "terms",
    "help",
  ]);

  // Passive read-only DOM inspection only (no private API fetches, no edit-endpoint calls).
  const navLinks = Array.from(
    document.querySelectorAll<HTMLAnchorElement>('nav a[href], [role="navigation"] a[href], header a[href]'),
  );
  for (const link of navLinks) {
    const href = link.getAttribute("href") || "";
    const match = href.match(/^\/([a-zA-Z0-9._]{2,30})\/$/);
    if (!match?.[1]) continue;
    const handle = match[1];
    if (reserved.has(handle.toLowerCase())) continue;
    const avatar = link.querySelector<HTMLImageElement>("img");
    const labelText = (link.textContent || link.getAttribute("aria-label") || "").trim();
    if (avatar || /profile|主页|个人资料/i.test(labelText)) {
      return {
        accountId: handle,
        username: handle,
        avatarUrl: avatar?.src?.startsWith("http") ? avatar.src : undefined,
        profileUrl: `https://www.instagram.com/${handle}/`,
      };
    }
  }

  // Inline hydration JSON & <script type="application/json"> payloads already present in page DOM
  const html = document.documentElement?.innerHTML || "";
  const viewerId =
    dsUserId ||
    html.match(/"(?:viewerId|actorID|ds_user_id|NON_FACEBOOK_USER_ID)"\s*:\s*"?(\d{4,})"?/)?.[1] ||
    html.match(/"viewer"\s*:\s*\{[^}]{0,300}"pk"\s*:\s*"?(\d{4,})"?/)?.[1];
  const username =
    html.match(/"viewer"\s*:\s*\{[^}]{0,300}"username"\s*:\s*"([a-zA-Z0-9._]{2,30})"/)?.[1] ||
    html.match(/"username"\s*:\s*"([a-zA-Z0-9._]{2,30})"/)?.[1];
  if (username && !reserved.has(username.toLowerCase())) {
    return {
      accountId: viewerId && viewerId !== "0" ? viewerId : username,
      username,
      profileUrl: `https://www.instagram.com/${username}/`,
    };
  }
  for (const script of Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="application/json"]'))) {
    const txt = script.textContent || "";
    if (!txt.includes("viewer") && !txt.includes("username")) continue;
    const matchUser =
      txt.match(/"viewer"\s*:\s*\{[^}]{0,400}"username"\s*:\s*"([a-zA-Z0-9._]{2,30})"/)?.[1] ||
      (dsUserId && txt.includes(dsUserId) ? txt.match(/"username"\s*:\s*"([a-zA-Z0-9._]{2,30})"/)?.[1] : undefined);
    if (matchUser && !reserved.has(matchUser.toLowerCase())) {
      return {
        accountId: viewerId && viewerId !== "0" ? viewerId : matchUser,
        username: matchUser,
        profileUrl: `https://www.instagram.com/${matchUser}/`,
      };
    }
  }
  return null;
}

export async function getInstagramAccountInfo(): Promise<AccountInfo | null> {
  const cooldown = await getPlatformRiskCooldown("instagram");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("instagram", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open Instagram tab. Zero SW fetches, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(["https://www.instagram.com/*"], extractInstagramFromTab);
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("instagram", openOutcome.reason);
    return null;
  }
  if (openOutcome.status === "authenticated") return { ...openOutcome.account, provider: "instagram" };
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("instagram", "strict_passive_only_no_open_tab");
}
