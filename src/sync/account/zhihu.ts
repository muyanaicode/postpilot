import type { AccountInfo } from "~sync/common";

export async function getZhihuAccountInfo(): Promise<AccountInfo | null> {
  const response = await fetch("https://www.zhihu.com/api/v4/me", {
    method: "GET",
    credentials: "include",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });

  if (response.status === 401 || response.status === 403) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Zhihu account request failed: HTTP ${response.status}`);
  }

  const data = (await response.json().catch(() => null)) as {
    id?: string;
    uid?: string;
    url_token?: string;
    name?: string;
    avatar_url?: string;
    headline?: string;
    follower_count?: number;
  } | null;

  if (!data?.name || (!data.id && !data.url_token && !data.uid)) {
    return null;
  }

  const accountId = String(data.url_token || data.id || data.uid);
  return {
    provider: "zhihu",
    accountId,
    username: String(data.name).trim(),
    description: data.headline || undefined,
    avatarUrl: data.avatar_url || undefined,
    profileUrl: data.url_token ? `https://www.zhihu.com/people/${data.url_token}` : "https://www.zhihu.com/creator",
    followerCount: typeof data.follower_count === "number" ? data.follower_count : undefined,
    extraData: { id: data.id, url_token: data.url_token },
  };
}
