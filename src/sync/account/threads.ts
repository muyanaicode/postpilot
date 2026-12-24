import type { AccountInfo } from "~sync/common";
import {
  type TabExtractedAccount,
  probeOpenTabAccountFallback,
  probeSilentTabAccountFallback,
} from "./tab-probe-helper";

function extractThreadsAccountFromTab(): TabExtractedAccount {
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

  const profileCandidates = Array.from(
    document.querySelectorAll<HTMLAnchorElement>(
      'nav a[href^="/@"], [role="navigation"] a[href^="/@"], header a[href^="/@"], a[href^="/@"]',
    ),
  );
  for (const link of profileCandidates) {
    const href = link.getAttribute("href") || "";
    const match = href.match(/^\/@([a-zA-Z0-9._]{2,40})(?:\/)?(?:[?#]|$)/);
    if (!match?.[1]) continue;
    const handle = match[1].trim();
    if (reserved.has(handle.toLowerCase())) continue;
    const inNavChrome = Boolean(link.closest('nav, [role="navigation"], header'));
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

  if (/"is_logged_in"\s*:\s*false/i.test(html) || document.querySelector('input[type="password"]')) {
    return { loggedOut: true };
  }
  return null;
}

export async function getThreadsAccountInfo(): Promise<AccountInfo | null> {
  try {
    const response = await fetch("https://www.threads.com/", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(5_000),
    });
    if (response.ok && !/\/login(?:[/?#]|$)/i.test(response.url)) {
      const html = await response.text();
      const isLoggedIn = /"is_logged_in"\s*:\s*true/i.test(html) || /"viewer"\s*:\s*\{[^}]*"username"\s*:/i.test(html);
      if (isLoggedIn) {
        const viewerBlock = html.match(/"viewer"\s*:\s*\{([^}]{10,600})\}/)?.[1] || html;
        const username = viewerBlock.match(/"username"\s*:\s*"([a-zA-Z0-9._]{2,40})"/)?.[1];
        const pk = viewerBlock.match(/"(?:pk|id)"\s*:\s*"?(\d{4,})"?/)?.[1] || username;
        if (username && pk) {
          return {
            provider: "threads",
            accountId: pk,
            username: username.trim(),
            profileUrl: `https://www.threads.com/@${username.trim()}`,
            extraData: { pk },
          };
        }
      }
    }
  } catch {
    // Fall through to open-tab / silent-tab fallback
  }

  const openTab = await probeOpenTabAccountFallback(
    ["https://www.threads.com/*", "https://www.threads.net/*"],
    extractThreadsAccountFromTab,
  );
  if (openTab) return { ...openTab, provider: "threads" };

  const silentTab = await probeSilentTabAccountFallback("https://www.threads.com/", extractThreadsAccountFromTab, {
    initialDelayMs: 650,
    maxAttempts: 5,
    intervalMs: 550,
    timeoutMs: 7_500,
  });
  return silentTab ? { ...silentTab, provider: "threads" } : null;
}
