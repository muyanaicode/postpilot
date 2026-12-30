import type { AccountInfo } from "~sync/common";
import { detectRiskSignal, getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

function extractWeixinChannelFromTab(): TabExtractedAccount {
  const bodyText = document.body?.innerText || "";
  if (
    /\/(?:checkpoint|challenge|suspended|disabled|locked)(?:[/?#]|$)/i.test(location.href) ||
    /账号异常|暂时停用|永久禁用|封禁|违反.{0,12}规则|账号受限|限制访问|安全验证/.test(bodyText)
  ) {
    return { loggedOut: true, riskReason: "weixinchannel_checkpoint_or_suspended" };
  }
  if (/\/login(?:\.html|[/?#]|$)/i.test(location.href)) return { loggedOut: true };
  const findName = (root: Document | ShadowRoot): { name: string; avatar?: string; sawLoginText: boolean } | null => {
    const nameEl =
      root.querySelector(".finder-nickname") ||
      root.querySelector(".account-info .name") ||
      root.querySelector("[class*='nickname']");
    const avatarEl = root.querySelector<HTMLImageElement>(
      ".finder-avatar img, .account-info img, img[class*='avatar']",
    );
    const text = nameEl?.textContent?.trim() || "";
    if (text && text.length <= 40 && !/登录|扫码/.test(text)) {
      return { name: text, avatar: avatarEl?.src || undefined, sawLoginText: false };
    }
    let sawLoginText = false;
    if (root.querySelector('iframe[src*="login"]')) {
      sawLoginText = true;
    }
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.shadowRoot) {
        const found = findName(el.shadowRoot);
        if (found?.name) return found;
        if (found?.sawLoginText) sawLoginText = true;
      }
    }
    if (!sawLoginText && root instanceof Document) {
      const bodyText = root.body?.innerText || "";
      if (/扫码登录|微信扫码登录/.test(bodyText)) sawLoginText = true;
    }
    return sawLoginText ? { name: "", sawLoginText: true } : null;
  };
  const found = findName(document);
  if (found?.name) {
    return {
      accountId: found.name,
      username: found.name,
      avatarUrl: found.avatar,
      profileUrl: "https://channels.weixin.qq.com/platform",
    };
  }
  if (found?.sawLoginText) return { loggedOut: true };
  return null;
}

export async function getWeixinChannelAccountInfo(): Promise<AccountInfo | null> {
  const cooldown = await getPlatformRiskCooldown("weixinchannel");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("weixinchannel", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open WeChat Channels tab. Zero private API calls, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(
    ["https://channels.weixin.qq.com/*"],
    extractWeixinChannelFromTab,
  );
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("weixinchannel", openOutcome.reason, { manualResetOnly: true });
    return null;
  }
  if (openOutcome.status === "authenticated") {
    const risk = detectRiskSignal(openOutcome.account.profileUrl || "", openOutcome.account.description);
    if (risk) {
      await tripPlatformRiskCooldown("weixinchannel", risk, { manualResetOnly: true });
      return null;
    }
    return { ...openOutcome.account, provider: "weixinchannel" };
  }
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("weixinchannel", openOutcome.reason || "strict_passive_only_no_open_tab");
}
