import type { AccountInfo } from "~sync/common";
import { getPlatformRiskCooldown, tripPlatformRiskCooldown } from "./probe-policy";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
} from "./tab-probe-helper";

function extractFacebookFromTab(): TabExtractedAccount {
  const bodyText = document.body?.innerText || "";
  if (
    /\/checkpoint|\/disabled|\/suspended|\/two_step_verification/i.test(location.href) ||
    /we suspended your account|your account has been disabled|暂时停用|永久禁用|违反.{0,12}规则|账号受限/i.test(
      bodyText,
    )
  ) {
    return { loggedOut: true, riskReason: "facebook_checkpoint_or_suspended" };
  }
  if (/\/login(?:\.php|[/?#]|$)/i.test(location.pathname)) {
    return { loggedOut: true };
  }
  if (document.querySelector('form[action*="login"], input[name="email"][type="text"]')) {
    return { loggedOut: true };
  }

  const html = document.documentElement?.innerHTML || "";
  const userId = html.match(/"USER_ID"\s*:\s*"(\d+)"/)?.[1] || html.match(/"ACCOUNT_ID"\s*:\s*"(\d+)"/)?.[1];
  if (!userId || userId === "0") {
    return null;
  }
  const rawName =
    html.match(/"NAME"\s*:\s*"((?:\\.|[^"\\])+)"/)?.[1] || html.match(/"SHORT_NAME"\s*:\s*"((?:\\.|[^"\\])+)"/)?.[1];
  let username = userId;
  if (rawName) {
    try {
      username = JSON.parse(`"${rawName}"`);
    } catch {
      username = rawName;
    }
  }
  return {
    accountId: userId,
    username: username.trim() || userId,
    profileUrl: `https://www.facebook.com/profile.php?id=${userId}`,
  };
}

export async function getFacebookAccountInfo(): Promise<AccountInfo | null> {
  const cooldown = await getPlatformRiskCooldown("facebook");
  if (cooldown.active) {
    throw new AccountProbeIndeterminateError("facebook", "risk_cooldown_active");
  }

  // Strictly passive: inspect only an already-open Facebook tab. Zero bare SW fetches, zero hidden tabs.
  const openOutcome = await probeOpenTabAccountDetailed(["https://www.facebook.com/*"], extractFacebookFromTab);
  if (openOutcome.status === "risk_blocked") {
    await tripPlatformRiskCooldown("facebook", openOutcome.reason);
    return null;
  }
  if (openOutcome.status === "authenticated") {
    return {
      ...openOutcome.account,
      provider: "facebook",
      extraData: { ...openOutcome.account.extraData, userId: openOutcome.account.accountId },
    };
  }
  if (openOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("facebook", "strict_passive_only_no_open_tab");
}
