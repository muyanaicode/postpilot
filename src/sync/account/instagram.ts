import type { AccountInfo } from "~sync/common";

export async function getInstagramAccountInfo(): Promise<AccountInfo | null> {
  const response = await fetch("https://www.instagram.com/accounts/edit/", {
    method: "GET",
    credentials: "include",
    headers: { Accept: "text/html" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  if (/\/accounts\/login/i.test(response.url)) return null;

  const html = await response.text();
  const viewerId =
    html.match(/"viewerId"\s*:\s*"(\d+)"/)?.[1] ||
    html.match(/"actorID"\s*:\s*"(\d+)"/)?.[1] ||
    html.match(/"ds_user_id"\s*:\s*"(\d+)"/)?.[1];
  const username =
    html.match(/"username"\s*:\s*"([a-zA-Z0-9._]{2,40})"/)?.[1] ||
    html.match(/"full_name"\s*:\s*"((?:\\.|[^"\\])+)"/)?.[1];

  if (!viewerId || viewerId === "0" || !username) {
    return null;
  }
  return {
    provider: "instagram",
    accountId: viewerId,
    username: username.trim(),
    profileUrl: `https://www.instagram.com/${username.trim()}/`,
    extraData: { viewerId },
  };
}
