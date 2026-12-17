import type { AccountInfo } from "~sync/common";
import { probeOpenTabAccountFallback } from "./tab-probe-helper";

export async function getKuaishouAccountInfo(): Promise<AccountInfo | null> {
  // Primary: Kuaishou Creator Center current user endpoint
  try {
    const response = await fetch("https://cp.kuaishou.com/rest/cp/creator/user/currUser", {
      method: "POST",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const json = (await response.json().catch(() => null)) as {
        result?: number;
        data?: {
          userId?: string | number;
          userName?: string;
          userAvatar?: string;
          fansCount?: number;
        };
      } | null;
      const user = json?.data;
      if (json?.result === 1 && user?.userName) {
        const uid = String(user.userId || user.userName);
        return {
          provider: "kuaishou",
          accountId: uid,
          username: String(user.userName).trim(),
          avatarUrl: user.userAvatar || undefined,
          profileUrl: `https://www.kuaishou.com/profile/${uid}`,
          followerCount: typeof user.fansCount === "number" ? user.fansCount : undefined,
          extraData: { userId: uid },
        };
      }
    }
  } catch {
    // Fall through to GraphQL fallback
  }

  // Fallback: Kuaishou web GraphQL userInfoQuery
  try {
    const gqlRes = await fetch("https://www.kuaishou.com/graphql", {
      method: "POST",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        operationName: "userInfoQuery",
        variables: {},
        query: "query userInfoQuery { visionOwnerInfo { id name avatar } }",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (gqlRes.ok) {
      const gql = (await gqlRes.json().catch(() => null)) as {
        data?: { visionOwnerInfo?: { id?: string; name?: string; avatar?: string } };
      } | null;
      const owner = gql?.data?.visionOwnerInfo;
      if (owner?.id && owner?.name) {
        return {
          provider: "kuaishou",
          accountId: String(owner.id),
          username: String(owner.name).trim(),
          avatarUrl: owner.avatar || undefined,
          profileUrl: `https://www.kuaishou.com/profile/${owner.id}`,
          extraData: { id: owner.id },
        };
      }
    }
  } catch {
    // Fall through to open-tab fallback
  }

  const fromTab = await probeOpenTabAccountFallback(["https://cp.kuaishou.com/*"], () => {
    if (/\/login|passport\.kuaishou/i.test(location.href)) return null;
    const nameEl =
      document.querySelector("[class*='user-name']") ||
      document.querySelector("[class*='userName']") ||
      document.querySelector(".header-user-name");
    const avatarEl = document.querySelector<HTMLImageElement>("img[class*='avatar'], .header-user img");
    const username = nameEl?.textContent?.trim() || "";
    if (!username || /登录|注册/.test(username)) return null;
    return {
      accountId: username,
      username,
      avatarUrl: avatarEl?.src || undefined,
      profileUrl: "https://cp.kuaishou.com/profile",
    };
  });
  if (fromTab) return { ...fromTab, provider: "kuaishou" };
  return null;
}
