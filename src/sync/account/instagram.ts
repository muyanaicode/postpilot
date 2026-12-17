import type { AccountInfo } from "~sync/common";
import {
  type TabExtractedAccount,
  probeOpenTabAccountFallback,
  probeSilentTabAccountFallback,
} from "./tab-probe-helper";

const RESERVED_IG_SEGMENTS = new Set([
  "instagram",
  "explore",
  "accounts",
  "reels",
  "direct",
  "stories",
  "legal",
  "about",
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
  "meta",
  "facebook",
  "threads",
]);

function isValidIgUsername(raw: string | undefined): raw is string {
  if (!raw) return false;
  const cleaned = raw.trim();
  return /^[a-zA-Z0-9._]{2,30}$/.test(cleaned) && !RESERVED_IG_SEGMENTS.has(cleaned.toLowerCase());
}

function extractInstagramFromHtml(html: string, authenticatedRoute: boolean): AccountInfo | null {
  const viewerId =
    html.match(/"(?:viewerId|actorID|ds_user_id|NON_FACEBOOK_USER_ID)"\s*:\s*"?(\d{4,})"?/)?.[1] ||
    html.match(/"viewer"\s*:\s*\{[^}]{0,300}"pk"\s*:\s*"?(\d{4,})"?/)?.[1];

  const candidateUsernames = [
    html.match(/"viewer"\s*:\s*\{[^}]{0,300}"username"\s*:\s*"([a-zA-Z0-9._]{2,30})"/)?.[1],
    html.match(/"username"\s*:\s*"([a-zA-Z0-9._]{2,30})"/)?.[1],
    html.match(/\\"username\\"\s*:\s*\\"([a-zA-Z0-9._]{2,30})\\"/)?.[1],
  ];
  const username = candidateUsernames.find(isValidIgUsername);

  if (!username) return null;
  const validId = viewerId && viewerId !== "0" ? viewerId : "";
  if (!validId && !authenticatedRoute) return null;

  return {
    provider: "instagram",
    accountId: validId || username,
    username,
    profileUrl: `https://www.instagram.com/${username}/`,
    ...(validId ? { extraData: { viewerId: validId } } : {}),
  };
}

async function extractInstagramFromTab(): Promise<TabExtractedAccount> {
  if (/\/accounts\/login/i.test(location.pathname)) {
    return { loggedOut: true };
  }
  if (document.querySelector('input[name="username"][type="text"], input[name="password"]')) {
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

  // 1) Same-origin authenticated profile form API
  try {
    const res = await fetch("/api/v1/accounts/edit/web_form_data/", {
      method: "GET",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "X-IG-App-ID": "936619743392459",
        "X-Requested-With": "XMLHttpRequest",
      },
    });
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as {
        form_data?: { username?: string; first_name?: string; biography?: string };
      } | null;
      const username = typeof data?.form_data?.username === "string" ? data.form_data.username.trim() : "";
      if (/^[a-zA-Z0-9._]{2,30}$/.test(username) && !reserved.has(username.toLowerCase())) {
        return {
          accountId: username,
          username,
          profileUrl: `https://www.instagram.com/${username}/`,
          description: data?.form_data?.biography || undefined,
        };
      }
    }
  } catch {
    // Fall through to DOM/script inspection
  }

  // 2) Sidebar navigation profile link with user avatar or Profile label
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

  // 3) Inline hydration JSON
  const html = document.documentElement?.innerHTML || "";
  const viewerId =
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
  return null;
}

export async function getInstagramAccountInfo(): Promise<AccountInfo | null> {
  // 1) Fast authenticated JSON API check
  try {
    const apiRes = await fetch("https://www.instagram.com/api/v1/accounts/edit/web_form_data/", {
      method: "GET",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "X-IG-App-ID": "936619743392459",
        "X-Requested-With": "XMLHttpRequest",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (apiRes.ok) {
      const payload = (await apiRes.json().catch(() => null)) as {
        form_data?: { username?: string; biography?: string };
      } | null;
      const username = payload?.form_data?.username?.trim();
      if (isValidIgUsername(username)) {
        return {
          provider: "instagram",
          accountId: username,
          username,
          profileUrl: `https://www.instagram.com/${username}/`,
          description: payload?.form_data?.biography || undefined,
        };
      }
    }
  } catch {
    // Continue to HTML fetch
  }

  // 2) Authenticated /accounts/edit/ SSR/CSR shell (unauthenticated requests redirect to /accounts/login/)
  try {
    const response = await fetch("https://www.instagram.com/accounts/edit/", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok && !/\/accounts\/login/i.test(response.url)) {
      const html = await response.text();
      const extracted = extractInstagramFromHtml(html, true);
      if (extracted) return extracted;
    }
  } catch {
    // Continue to tab fallback
  }

  // 3) Reuse open Instagram tab or open a silent unfocused background tab for CSR hydration
  const openTab = await probeOpenTabAccountFallback(["https://www.instagram.com/*"], extractInstagramFromTab);
  if (openTab) return { ...openTab, provider: "instagram" };

  const silentTab = await probeSilentTabAccountFallback("https://www.instagram.com/", extractInstagramFromTab, {
    initialDelayMs: 900,
    maxAttempts: 7,
    intervalMs: 650,
    timeoutMs: 10_500,
  });
  return silentTab ? { ...silentTab, provider: "instagram" } : null;
}
