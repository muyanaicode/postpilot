import type { AccountInfo } from "~sync/common";
import { getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

function extractThreadsAccountFromTab(): TabExtractedAccount {
  const bodyText = document.body?.innerText || "";
  if (
    /\/challenge|\/checkpoint|\/suspended|\/disabled/i.test(location.href) ||
    /we suspended your account|your account has been disabled|暂时停用|永久禁用|违反.{0,12}规则/i.test(bodyText)
  ) {
    return { loggedOut: true, riskReason: "threads_checkpoint_or_suspended" };
  }
  if (/\/login(?:[/?#]|$)/i.test(location.href)) return { loggedOut: true };
  const reserved = new Set([
    "",
    "following",
    "for_you",
    "search",
    "activity",
    "notifications",
    "settings",
    "login",
    "accounts",
    "explore",
    "insights",
    "ghost_posts",
    "drafts",
    "saved",
    "liked",
  ]);

  const html = document.documentElement?.innerHTML || "";
  const viewerBlock = html.match(/"viewer"\s*:\s*\{([^}]{10,600})\}/)?.[1] || "";
  if (viewerBlock) {
    const username = viewerBlock.match(/"username"\s*:\s*"([a-zA-Z0-9._]{2,40})"/)?.[1];
    const pk = viewerBlock.match(/"(?:pk|id)"\s*:\s*"?(\d{4,})"?/)?.[1] || username;
    if (username && pk && !reserved.has(username.toLowerCase())) {
      return {
        accountId: pk,
        username: username.trim(),
        profileUrl: `https://www.threads.com/@${username.trim()}`,
      };
    }
  }

  for (const script of Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="application/json"]'))) {
    const txt = script.textContent || "";
    if (!txt.includes("viewer") && !txt.includes("current_user")) continue;
    const block =
      txt.match(/"viewer"\s*:\s*\{([^}]{10,600})\}/)?.[1] ||
      txt.match(/"current_user"\s*:\s*\{([^}]{10,600})\}/)?.[1] ||
      "";
    const username = block.match(/"username"\s*:\s*"([a-zA-Z0-9._]{2,40})"/)?.[1];
    const pk = block.match(/"(?:pk|id)"\s*:\s*"?(\d{4,})"?/)?.[1] || username;
    if (username && pk && !reserved.has(username.toLowerCase())) {
      return {
        accountId: pk,
        username: username.trim(),
        profileUrl: `https://www.threads.com/@${username.trim()}`,
      };
    }
  }

  const profileCandidates = Array.from(
    document.querySelectorAll<HTMLAnchorElement>(
      'nav a[href^="/@"], aside a[href^="/@"], [role="navigation"] a[href^="/@"], header a[href^="/@"], a[href^="/@"]',
    ),
  );
  for (const link of profileCandidates) {
    const href = link.getAttribute("href") || "";
    const match = href.match(/^\/@([a-zA-Z0-9._]{2,40})(?:\/)?(?:[?#]|$)/);
    if (!match?.[1]) continue;
    const handle = match[1].trim();
    if (reserved.has(handle.toLowerCase())) continue;
    const inNavChrome = Boolean(link.closest('nav, aside, [role="navigation"], header'));
    const label = [
      link.textContent,
      link.getAttribute("aria-label"),
      link.querySelector("svg")?.getAttribute("aria-label"),
      link.querySelector("svg title")?.textContent,
    ]
      .filter(Boolean)
      .join(" ")
      .trim();
    const isProfileLabel = /profile|主页|个人资料/i.test(label);
    const avatar = link.querySelector<HTMLImageElement>("img");
    if (isProfileLabel || (inNavChrome && avatar)) {
      return {
        accountId: handle,
        username: handle,
        avatarUrl: avatar?.src?.startsWith("http") ? avatar.src : undefined,
        profileUrl: `https://www.threads.com/@${handle}`,
      };
    }
  }

  const hasViewerUsername = /"viewer"\s*:\s*\{[^}]*"username"\s*:\s*"/i.test(html);
  if (
    document.querySelector('input[type="password"]') ||
    (/"is_logged_in"\s*:\s*false/i.test(html) && !hasViewerUsername)
  ) {
    return { loggedOut: true };
  }
  return null;
}

export async function getThreadsAccountInfo(): Promise<AccountInfo | null> {
  const cooldown = await getPlatformRiskCooldown("threads");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("threads", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open Threads tab. Zero SW fetches, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(
    ["https://www.threads.com/*", "https://www.threads.net/*"],
    extractThreadsAccountFromTab,
  );
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("threads", openOutcome.reason);
    return null;
  }
  if (openOutcome.status === "authenticated") return { ...openOutcome.account, provider: "threads" };
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("threads", "strict_passive_only_no_open_tab");
}
