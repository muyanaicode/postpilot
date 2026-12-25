import type { AccountInfo } from "~sync/common";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
  probeSilentTabAccountDetailed,
} from "./tab-probe-helper";

async function extractXAccountFromTab(): Promise<TabExtractedAccount> {
  if (/\/i\/flow\/login|\/login/i.test(location.href)) return { loggedOut: true };

  const reserved = new Set([
    "",
    "home",
    "explore",
    "notifications",
    "messages",
    "login",
    "i",
    "unknown",
    "settings",
    "search",
    "compose",
    "intent",
    "account",
    "signup",
    "tos",
    "privacy",
  ]);
  const isValidHandle = (raw: string | undefined): raw is string => {
    if (!raw) return false;
    const cleaned = raw.trim().replace(/^@/, "");
    return /^[A-Za-z0-9_]{1,20}$/.test(cleaned) && !reserved.has(cleaned.toLowerCase());
  };

  const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
  const readSwitcherMeta = (handle: string): TabExtractedAccount => {
    const avatarEl = switcher?.querySelector<HTMLImageElement>("img");
    const displayText = switcher?.querySelector("span")?.textContent?.trim() || `@${handle}`;
    return {
      accountId: handle,
      username: displayText,
      avatarUrl: avatarEl?.src || undefined,
      profileUrl: `https://x.com/${handle}`,
    };
  };

  // 1) Desktop expanded sidebar profile link
  const profileLink = document.querySelector<HTMLAnchorElement>('a[data-testid="AppTabBar_Profile_Link"]');
  const hrefHandle = (profileLink?.getAttribute("href") || "").replace(/^\//, "").split(/[/?#]/)[0] || "";
  if (isValidHandle(hrefHandle)) {
    return readSwitcherMeta(hrefHandle);
  }

  // 2) Account switcher button (@handle + display name + avatar)
  if (switcher) {
    const switcherHandle = (switcher.textContent || "").match(/@([A-Za-z0-9_]{1,20})/)?.[1] || "";
    if (isValidHandle(switcherHandle)) {
      return readSwitcherMeta(switcherHandle);
    }
  }

  // 3) UserAvatar-Container-<handle> in nav/header/switcher/composer (exclude timeline tweets & user cells)
  const avatarContainers = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="UserAvatar-Container-"]'));
  const chromeFirst = [
    ...avatarContainers.filter((el) =>
      Boolean(el.closest('header, nav, [data-testid="SideNav_AccountSwitcher_Button"]')),
    ),
    ...avatarContainers.filter(
      (el) =>
        !el.closest('header, nav, [data-testid="SideNav_AccountSwitcher_Button"]') &&
        !el.closest('article[data-testid="tweet"], [data-testid="UserCell"], [data-testid="TypeaheadUser"]') &&
        !el.closest('[data-testid="sidebarColumn"], [data-testid="trend"]'),
    ),
  ];
  for (const el of chromeFirst) {
    const testId = el.getAttribute("data-testid") || "";
    const candidate = testId.slice("UserAvatar-Container-".length).trim();
    if (!isValidHandle(candidate)) continue;
    const avatarEl = el.querySelector<HTMLImageElement>("img");
    const displayText = switcher?.querySelector("span")?.textContent?.trim() || `@${candidate}`;
    return {
      accountId: candidate,
      username: displayText,
      avatarUrl: avatarEl?.src || undefined,
      profileUrl: `https://x.com/${candidate}`,
    };
  }

  // 4) Zero-secret twid cookie lookup against __INITIAL_STATE__ / inline <script> tags
  const twid = document.cookie.match(/(?:^|;\s*)twid="?u(?:%3D|=)(\d+)"?/i)?.[1] || "";
  if (twid) {
    type InitialStateUser = {
      screen_name?: string;
      name?: string;
      description?: string;
      profile_image_url_https?: string;
      followers_count?: number;
    };
    const state = (
      globalThis as {
        __INITIAL_STATE__?: {
          entities?: { users?: { entities?: Record<string, InitialStateUser> } };
        };
      }
    ).__INITIAL_STATE__;
    const stateUser = state?.entities?.users?.entities?.[twid];
    if (isValidHandle(stateUser?.screen_name)) {
      return {
        accountId: stateUser.screen_name,
        username: stateUser.name || `@${stateUser.screen_name}`,
        avatarUrl: stateUser.profile_image_url_https || undefined,
        profileUrl: `https://x.com/${stateUser.screen_name}`,
        description: stateUser.description || undefined,
      };
    }

    const forwardRe = new RegExp(`"id_str"\\s*:\\s*"${twid}"[^{}]{0,600}"screen_name"\\s*:\\s*"([A-Za-z0-9_]{1,20})"`);
    const backwardRe = new RegExp(`"screen_name"\\s*:\\s*"([A-Za-z0-9_]{1,20})"[^{}]{0,600}"id_str"\\s*:\\s*"${twid}"`);
    const scripts = Array.from(document.querySelectorAll("script"));
    for (const script of scripts) {
      const text = script.textContent || "";
      if (!text.includes(twid)) continue;
      const handleMatch = text.match(forwardRe)?.[1] || text.match(backwardRe)?.[1];
      if (isValidHandle(handleMatch)) {
        return readSwitcherMeta(handleMatch);
      }
    }

    // 5) Same-origin zero-secret redirect fallback: /i/user/<twid> -> https://x.com/<handle>
    try {
      const redirectRes = await fetch(`/i/user/${twid}`, {
        method: "GET",
        credentials: "include",
        redirect: "follow",
        signal: AbortSignal.timeout(3_500),
      });
      const redirectedHandle =
        redirectRes.url.match(/^https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,20})(?:[/?#]|$)/i)?.[1] || "";
      if (isValidHandle(redirectedHandle)) {
        return readSwitcherMeta(redirectedHandle);
      }
    } catch {
      // Ignore redirect fallback failure and allow next polling attempt
    }
  }

  // 6) Report loggedOut ONLY when login UI is present AND twid cookie is absent
  if (!twid && document.querySelector('a[data-testid="loginButton"], input[autocomplete="username"]')) {
    return { loggedOut: true };
  }
  return null;
}

export async function getXAccountInfo(): Promise<AccountInfo | null> {
  // 1) Open-tab first (~150ms when x.com / twitter.com is already open; avoids 5s SW fetch penalty)
  const openOutcome = await probeOpenTabAccountDetailed(
    ["https://x.com/*", "https://twitter.com/*"],
    extractXAccountFromTab,
  );
  if (openOutcome.status === "authenticated") return { ...openOutcome.account, provider: "x" };
  if (openOutcome.status === "logged_out") return null;

  // 2) Service Worker HTML fetch (3s cap so silent-tab fallback still has ample budget)
  try {
    const response = await fetch("https://x.com/home", {
      method: "GET",
      headers: {
        Accept: "text/html",
        "Content-Type": "text/html",
      },
      credentials: "include",
      signal: AbortSignal.timeout(3_000),
    });

    if (response.ok && !/\/i\/flow\/login|\/login/i.test(response.url)) {
      const htmlText = await response.text();

      const initialStateMatch = htmlText.match(/window\.__INITIAL_STATE__\s*=\s*(\{.+?\})(?:\s*;|\s*<\/script>)/s);
      if (initialStateMatch?.[1]) {
        const jsonStr = initialStateMatch[1];
        let initialState: {
          session?: { user_id?: string };
          entities?: {
            users?: {
              entities?: Record<
                string,
                {
                  screen_name?: string;
                  name?: string;
                  description?: string;
                  profile_image_url_https?: string;
                  followers_count?: number;
                }
              >;
            };
          };
        } | null = null;
        try {
          initialState = JSON.parse(jsonStr);
        } catch {
          const cleanedJsonStr = jsonStr
            .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
            .replace(/:undefined,/g, ":null,")
            .replace(/:undefined}/g, ":null}");
          try {
            initialState = JSON.parse(cleanedJsonStr);
          } catch {
            initialState = null;
          }
        }
        const usersEntities = initialState?.entities?.users?.entities;
        if (usersEntities && Object.keys(usersEntities).length > 0) {
          const sessionUserId = initialState?.session?.user_id;
          const userId = sessionUserId && usersEntities[sessionUserId] ? sessionUserId : Object.keys(usersEntities)[0];
          const userInfo = usersEntities[userId];
          if (userInfo?.screen_name) {
            return {
              provider: "x",
              accountId: userInfo.screen_name,
              username: userInfo.name || `@${userInfo.screen_name}`,
              description: userInfo.description,
              profileUrl: `https://x.com/${userInfo.screen_name}`,
              avatarUrl: userInfo.profile_image_url_https,
              followerCount: typeof userInfo.followers_count === "number" ? userInfo.followers_count : undefined,
              extraData: { screen_name: userInfo.screen_name },
            };
          }
        }
      }

      // Secondary: script-tag screen_name extraction when X returns CSR shell
      const screenNameMatch = htmlText.match(/"screen_name"\s*:\s*"([A-Za-z0-9_]{1,20})"/);
      const nameMatch = htmlText.match(/"name"\s*:\s*"((?:\\.|[^"\\]){1,60})"/);
      if (
        screenNameMatch?.[1] &&
        !/^(home|explore|notifications|messages|login|i|unknown)$/i.test(screenNameMatch[1])
      ) {
        const handle = screenNameMatch[1];
        let displayName = `@${handle}`;
        if (nameMatch?.[1]) {
          try {
            displayName = JSON.parse(`"${nameMatch[1]}"`);
          } catch {
            displayName = nameMatch[1];
          }
        }
        return {
          provider: "x",
          accountId: handle,
          username: displayName,
          profileUrl: `https://x.com/${handle}`,
          extraData: { screen_name: handle },
        };
      }
    }
  } catch {
    // Fall through to silent-tab fallback
  }

  // 3) Silent background tab probe with probeWhileLoading for heavy infinite-scroll SPA
  const silentOutcome = await probeSilentTabAccountDetailed("https://x.com/home", extractXAccountFromTab, {
    timeoutMs: 10_500,
    initialDelayMs: 400,
    maxAttempts: 12,
    intervalMs: 500,
    probeWhileLoading: true,
  });
  if (silentOutcome.status === "authenticated") return { ...silentOutcome.account, provider: "x" };
  if (silentOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("x", silentOutcome.reason);
}
