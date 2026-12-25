import type { AccountInfo } from "~sync/common";
import { AccountProbeIndeterminateError } from "./tab-probe-helper";

export async function getFacebookAccountInfo(): Promise<AccountInfo | null> {
  const response = await fetch("https://www.facebook.com/me", {
    method: "GET",
    credentials: "include",
    headers: { Accept: "text/html" },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status >= 500 || response.status === 429) {
    throw new AccountProbeIndeterminateError("facebook", `http_${response.status}`);
  }
  if (!response.ok) return null;
  if (/\/login(?:\.php|[/?#]|$)/i.test(response.url)) return null;

  const html = await response.text();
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
    provider: "facebook",
    accountId: userId,
    username: username.trim() || userId,
    profileUrl: `https://www.facebook.com/profile.php?id=${userId}`,
    extraData: { userId },
  };
}
