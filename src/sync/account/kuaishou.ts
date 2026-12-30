import type { AccountInfo } from "~sync/common";
import { detectRiskSignal, getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

function extractKuaishouFromPage(): TabExtractedAccount {
  const bodyTxt = document.body?.innerText || "";
  if (
    /\/(?:checkpoint|challenge|suspended|disabled|locked|security\/check)(?:[/?#]|$)/i.test(location.href) ||
    /账号异常|暂时停用|永久禁用|封禁|违反.{0,12}规则|账号受限|限制访问|安全验证/.test(bodyTxt)
  ) {
    return { loggedOut: true, riskReason: "kuaishou_checkpoint_or_suspended" };
  }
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
  const cooldown = await getPlatformRiskCooldown("kuaishou");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("kuaishou", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open Kuaishou Creator tab. Zero SW fetches, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(["https://cp.kuaishou.com/*"], extractKuaishouFromPage);
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("kuaishou", openOutcome.reason, { manualResetOnly: true });
    return null;
  }
  if (openOutcome.status === "authenticated") {
    const risk = detectRiskSignal(openOutcome.account.profileUrl || "", openOutcome.account.description);
    if (risk) {
      await tripPlatformRiskCooldown("kuaishou", risk, { manualResetOnly: true });
      return null;
    }
    return { ...openOutcome.account, provider: "kuaishou" };
  }
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("kuaishou", openOutcome.reason || "strict_passive_only_no_open_tab");
}
