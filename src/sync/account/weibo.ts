import type { AccountInfo } from "~sync/common";
import { detectRiskSignal, getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

function extractWeiboFromTab(): TabExtractedAccount {
  const bodyText = document.body?.innerText || "";
  if (
    /\/(?:checkpoint|challenge|suspended|disabled|locked|security\/check)(?:[/?#]|$)/i.test(location.href) ||
    /账号异常|暂时停用|永久禁用|封禁|违反.{0,12}规则|账号受限|限制访问|安全验证/.test(bodyText)
  ) {
    return { loggedOut: true, riskReason: "weibo_checkpoint_or_suspended" };
  }
  if (/passport\.weibo|newlogin|login\.sina/i.test(location.href)) {
    return { loggedOut: true };
  }
  const win = window as unknown as {
    $CONFIG?: { uid?: string | number | null; nick?: string | null };
  };
  let uid = win.$CONFIG?.uid ? String(win.$CONFIG.uid).trim() : "";
  if (!/^\d{5,}$/.test(uid)) {
    const profileLink = document.querySelector<HTMLAnchorElement>('a[href*="/u/"]');
    const linkMatch = profileLink?.getAttribute("href")?.match(/\/u\/(\d{5,})/);
    if (linkMatch?.[1]) uid = linkMatch[1];
  }
  if (!/^\d{5,}$/.test(uid)) {
    const html = document.documentElement?.innerHTML || "";
    uid = html.match(/\$CONFIG\['uid'\]\s*=\s*'(\d{5,})'/)?.[1] || html.match(/"idstr"\s*:\s*"(\d{5,})"/)?.[1] || "";
  }

  if (/^\d{5,}$/.test(uid)) {
    const nick = typeof win.$CONFIG?.nick === "string" ? win.$CONFIG.nick.trim() : "";
    const domNick =
      document.querySelector('[class*="head_name"], [class*="ProfileHeader_name"], .gn_name')?.textContent?.trim() ||
      "";
    const avatarEl = document.querySelector<HTMLImageElement>(
      'img[class*="avatar"], .gn_face img, img[class*="ProfileHeader_pic"]',
    );
    return {
      accountId: uid,
      username: nick || domNick || `微博用户 ${uid}`,
      avatarUrl: avatarEl?.src?.startsWith("http") ? avatarEl.src : undefined,
      profileUrl: `https://weibo.com/u/${uid}`,
    };
  }

  const hasLoginPrompt = Boolean(
    document.querySelector('a[href*="passport.weibo"], [class*="LoginBtn"], [class*="login_btn"]'),
  );
  const hasSubCookie = /(?:^|;\s*)SUB=/.test(document.cookie || "");
  if (hasLoginPrompt && !hasSubCookie) {
    return { loggedOut: true };
  }
  return null;
}

export async function getWeiboAccountInfo(): Promise<AccountInfo | null> {
  const cooldown = await getPlatformRiskCooldown("weibo");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("weibo", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open Weibo tab. Zero private API calls, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(
    ["https://weibo.com/*", "https://www.weibo.com/*", "https://m.weibo.cn/*"],
    extractWeiboFromTab,
  );
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("weibo", openOutcome.reason, { manualResetOnly: true });
    return null;
  }
  if (openOutcome.status === "authenticated") {
    const risk = detectRiskSignal(openOutcome.account.profileUrl || "", openOutcome.account.description);
    if (risk) {
      await tripPlatformRiskCooldown("weibo", risk, { manualResetOnly: true });
      return null;
    }
    return { ...openOutcome.account, provider: "weibo" };
  }
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("weibo", openOutcome.reason || "strict_passive_only_no_open_tab");
}
