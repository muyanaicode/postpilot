import type { AccountInfo } from "~sync/common";
import {
  type TabExtractedAccount,
  probeOpenTabAccountFallback,
  probeSilentTabAccountFallback,
} from "./tab-probe-helper";

function extractXAccountFromTab(): TabExtractedAccount {
  if (/\/i\/flow\/login|\/login/i.test(location.href)) return { loggedOut: true };
  const profileLink = document.querySelector<HTMLAnchorElement>('a[data-testid="AppTabBar_Profile_Link"]');
  const href = profileLink?.getAttribute("href") || "";
  let handle = href.replace(/^\//, "").split(/[/?#]/)[0] || "";
  const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
  if (!handle && switcher) {
    const match = (switcher.textContent || "").match(/@([A-Za-z0-9_]{1,20})/);
    handle = match?.[1] || "";
  }
  if (!handle || /^(home|explore|notifications|messages|login|i)$/i.test(handle)) {
    if (document.querySelector('a[data-testid="loginButton"], input[autocomplete="username"]')) {
      return { loggedOut: true };
    }
    return null;
  }
  const avatarEl = switcher?.querySelector<HTMLImageElement>("img");
  const displayText = switcher?.querySelector("span")?.textContent?.trim() || `@${handle}`;
  return {
    accountId: handle,
    username: displayText,
    avatarUrl: avatarEl?.src || undefined,
    profileUrl: `https://x.com/${handle}`,
  };
}

export async function getXAccountInfo(): Promise<AccountInfo | null> {
  // 直接使用fetch API获取 X 页面HTML
  try {
    const response = await fetch("https://x.com/home", {
      method: "GET",
      headers: {
        Accept: "text/html",
        "Content-Type": "text/html",
      },
      credentials: "include", // 包含cookie以确保认证
      signal: AbortSignal.timeout(5_000),
    });

    if (response.ok && !/\/i\/flow\/login|\/login/i.test(response.url)) {
      const htmlText = await response.text();

      // 解析window.__INITIAL_STATE__
      const initialStateMatch = htmlText.match(/window\.__INITIAL_STATE__\s*=\s*(\{.+?\})(?:\s*;|\s*<\/script>)/s);
      if (initialStateMatch?.[1]) {
        const jsonStr = initialStateMatch[1];
        let initialState: {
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
          const userId = Object.keys(usersEntities)[0];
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
      if (screenNameMatch?.[1]) {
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
    // Fall through to open-tab fallback
  }

  const fromTab = await probeOpenTabAccountFallback(
    ["https://x.com/*", "https://twitter.com/*"],
    extractXAccountFromTab,
  );
  if (fromTab) return { ...fromTab, provider: "x" };

  const silentTab = await probeSilentTabAccountFallback("https://x.com/home", extractXAccountFromTab, {
    initialDelayMs: 650,
    maxAttempts: 5,
    intervalMs: 500,
    timeoutMs: 7_500,
  });
  return silentTab ? { ...silentTab, provider: "x" } : null;
}
