import type { AccountInfo } from "~sync/common";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
  probeSilentTabAccountDetailed,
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
  // 1) Open-tab first (instant when Threads is already open)
  const openOutcome = await probeOpenTabAccountDetailed(
    ["https://www.threads.com/*", "https://www.threads.net/*"],
    extractThreadsAccountFromTab,
  );
  if (openOutcome.status === "authenticated") return { ...openOutcome.account, provider: "threads" };
  if (openOutcome.status === "logged_out") return null;

  // 2) Fast HTML check
  try {
    const response = await fetch("https://www.threads.com/", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(4_000),
    });
    if (/\/login(?:[/?#]|$)/i.test(response.url)) {
      return null;
    }
    if (response.ok) {
      const html = await response.text();
      const hasViewerUsername = /"viewer"\s*:\s*\{[^}]*"username"\s*:/i.test(html);
      if (/"is_logged_in"\s*:\s*false/i.test(html) && !hasViewerUsername) {
        return null;
      }
      const isLoggedIn = /"is_logged_in"\s*:\s*true/i.test(html) || hasViewerUsername;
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
    // Fall through to silent-tab fallback
  }

  // 3) Silent unfocused background tab probe with probeWhileLoading
  const silentOutcome = await probeSilentTabAccountDetailed("https://www.threads.com/", extractThreadsAccountFromTab, {
    initialDelayMs: 500,
    maxAttempts: 10,
    intervalMs: 500,
    timeoutMs: 10_500,
    probeWhileLoading: true,
  });
  if (silentOutcome.status === "authenticated") return { ...silentOutcome.account, provider: "threads" };
  if (silentOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("threads", silentOutcome.reason);
}
