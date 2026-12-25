import type { AccountInfo } from "~sync/common";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountFallback,
  probeSilentTabAccountDetailed,
} from "./tab-probe-helper";

function extractKuaishouFromPage(): TabExtractedAccount {
  if (/passport\.kuaishou|\/login/i.test(location.href)) {
    return { loggedOut: true };
  }
  const nameEl =
    document.querySelector(".user-info-name") ||
    document.querySelector(".header-info-card .user-name") ||
    document.querySelector("span.user__name") ||
    document.querySelector("[class*='user-info-name']") ||
    document.querySelector("[class*='user-name']") ||
    document.querySelector("[class*='userName']") ||
    document.querySelector(".header-user-name");
  const avatarImg = document.querySelector<HTMLImageElement>("img.user-image, img[class*='avatar'], .header-user img");
  const rawName = nameEl?.textContent?.trim() || avatarImg?.getAttribute("alt")?.trim() || "";
  const username = rawName.trim();

  if (!username || /^(?:登录|立即登录|扫码登录|注册)$/.test(username)) {
    const bodyTxt = document.body?.innerText || "";
    if (/立即登录|扫码登录|手机号登录/.test(bodyTxt) && !/发布作品|作品管理/.test(bodyTxt)) {
      return { loggedOut: true };
    }
    return null;
  }

  const rawIdText =
    document.querySelector(".user-info-id, [class*='user-id'], [class*='kwaiId']")?.textContent?.trim() || "";
  const cleanedId = rawIdText
    .replace(/^.*?(?:快手号|ID)[：:\s]*/i, "")
    .split(/\s+/)[0]
    ?.trim();
  const accountId = cleanedId && cleanedId.length <= 40 ? cleanedId : username;

  return {
    accountId,
    username,
    avatarUrl: avatarImg?.src || undefined,
    profileUrl: "https://cp.kuaishou.com/profile",
  };
}

export async function getKuaishouAccountInfo(): Promise<AccountInfo | null> {
  // Step 1: Instant probe if a Kuaishou Creator tab is already open
  const fromOpenTab = await probeOpenTabAccountFallback(["https://cp.kuaishou.com/*"], extractKuaishouFromPage);
  if (fromOpenTab) return { ...fromOpenTab, provider: "kuaishou" };

  // Step 2: Fast logged-out short-circuit (0 tabs if redirected to passport/login)
  try {
    const res = await fetch("https://cp.kuaishou.com/profile", {
      method: "GET",
      credentials: "include",
      redirect: "follow",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(8_000),
    });
    if (/passport\.kuaishou|\/login/i.test(res.url)) {
      return null;
    }
  } catch {
    // Fall through to silent tab probe
  }

  // Step 3: Silent unfocused background tab probe on cp.kuaishou.com/profile
  const silentOutcome = await probeSilentTabAccountDetailed(
    "https://cp.kuaishou.com/profile",
    extractKuaishouFromPage,
    {
      initialDelayMs: 600,
      maxAttempts: 7,
      intervalMs: 450,
      timeoutMs: 9_500,
    },
  );
  if (silentOutcome.status === "authenticated") return { ...silentOutcome.account, provider: "kuaishou" };
  if (silentOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("kuaishou", silentOutcome.reason);
}
