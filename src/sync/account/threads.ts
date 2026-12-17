import type { AccountInfo } from "~sync/common";

export async function getThreadsAccountInfo(): Promise<AccountInfo | null> {
  const response = await fetch("https://www.threads.com/", {
    method: "GET",
    credentials: "include",
    headers: { Accept: "text/html" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  if (/\/login(?:[/?#]|$)/i.test(response.url)) return null;

  const html = await response.text();
  const isLoggedIn = /"is_logged_in"\s*:\s*true/i.test(html) || /"viewer"\s*:\s*\{[^}]*"username"\s*:/i.test(html);
  if (!isLoggedIn) return null;

  const viewerBlock = html.match(/"viewer"\s*:\s*\{([^}]{10,600})\}/)?.[1] || html;
  const username = viewerBlock.match(/"username"\s*:\s*"([a-zA-Z0-9._]{2,40})"/)?.[1];
  const pk = viewerBlock.match(/"(?:pk|id)"\s*:\s*"?(\d{4,})"?/)?.[1] || username;
  if (!username || !pk) return null;

  return {
    provider: "threads",
    accountId: pk,
    username: username.trim(),
    profileUrl: `https://www.threads.com/@${username.trim()}`,
    extraData: { pk },
  };
}
