import type { AccountInfo } from "~sync/common";
import { detectRiskSignal, getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

function extractRednoteCreatorFromPage(): TabExtractedAccount {
  const bodyTxt = document.body?.innerText || "";
  if (
    /\/(?:checkpoint|challenge|suspended|disabled|locked|security\/check)(?:[/?#]|$)/i.test(location.href) ||
    /账号异常|暂时停用|永久禁用|封禁|违反.{0,12}规则|账号受限|限制访问|安全验证/.test(bodyTxt)
  ) {
    return { loggedOut: true, riskReason: "rednote_checkpoint_or_suspended" };
  }
  if (/\/login/i.test(location.href) || /短信登录|扫码登录|手机号登录/.test(bodyTxt)) {
    return { loggedOut: true };
  }

  // Only trust creator localStorage after creator navigation actually rendered (avoid stale cache on 401 redirect)
  if (!/发布笔记|发布视频|内容管理|数据看板/.test(bodyTxt)) {
    return null;
  }

  let accountId = "";
  let username = "";
  let avatarUrl: string | undefined;
  let description: string | undefined;

  for (const storageKey of ["USER_INFO_FOR_BIZ", "USER_INFO"]) {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const userObj =
        parsed.userInfo && typeof parsed.userInfo === "object" ? (parsed.userInfo as Record<string, unknown>) : parsed;
      const nameCandidate = String(userObj.userName || userObj.nickname || userObj.name || "").trim();
      const idCandidate = String(userObj.userId || userObj.user_id || userObj.redId || userObj.id || "").trim();
      if (nameCandidate) {
        username = nameCandidate;
        accountId = idCandidate || nameCandidate;
        avatarUrl =
          typeof userObj.userAvatar === "string"
            ? userObj.userAvatar
            : typeof userObj.avatar === "string"
              ? userObj.avatar
              : typeof userObj.images === "string"
                ? userObj.images
                : undefined;
        description =
          typeof userObj.userDesc === "string"
            ? userObj.userDesc
            : typeof userObj.desc === "string"
              ? userObj.desc
              : undefined;
        break;
      }
    } catch {
      // Ignore malformed storage entry
    }
  }

  if (!username) {
    const domName =
      document.querySelector("[class*='user-name']")?.textContent?.trim() ||
      document.querySelector("[class*='account-name']")?.textContent?.trim() ||
      document.querySelector(".name-box")?.textContent?.trim() ||
      "";
    if (domName && !/登录|注册/.test(domName)) {
      username = domName;
      accountId = domName;
    }
  }

  if (!username || !accountId) return null;
  return {
    accountId,
    username,
    avatarUrl,
    description,
    profileUrl:
      accountId && accountId !== username
        ? `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(accountId)}`
        : "https://creator.xiaohongshu.com/new/home",
  };
}

export async function getRednoteAccountInfo(): Promise<AccountInfo | null> {
  const cooldown = await getPlatformRiskCooldown("rednote");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("rednote", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open RedNote Creator tab. Zero private API fetches, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(
    ["https://creator.xiaohongshu.com/*", "https://www.xiaohongshu.com/*"],
    extractRednoteCreatorFromPage,
  );
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("rednote", openOutcome.reason, { manualResetOnly: true });
    return null;
  }
  if (openOutcome.status === "authenticated") {
    const risk = detectRiskSignal(openOutcome.account.profileUrl || "", openOutcome.account.description);
    if (risk) {
      await tripPlatformRiskCooldown("rednote", risk, { manualResetOnly: true });
      return null;
    }
    return { ...openOutcome.account, provider: "rednote" };
  }
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("rednote", openOutcome.reason || "strict_passive_only_no_open_tab");
}
