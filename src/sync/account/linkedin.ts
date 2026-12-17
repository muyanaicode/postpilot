import type { AccountInfo } from "~sync/common";

export const LINKEDIN_PUBLISH_URL = "https://www.linkedin.com/feed/?shareActive=true";

export async function getLinkedinAccountInfo(): Promise<AccountInfo | null> {
  const response = await fetch("https://www.linkedin.com/notifications/?filter=jobs_all", {
    credentials: "include",
    headers: { Accept: "text/html" },
  });
  if (!response.ok) throw new Error(`LinkedIn account request failed: HTTP ${response.status}`);
  const hostname = new URL(response.url).hostname;
  if (hostname !== "linkedin.com" && !hostname.endsWith(".linkedin.com")) {
    throw new Error("LinkedIn international website redirected outside linkedin.com");
  }
  const html = (await response.text()).replace(/&quot;|&#34;/g, '"');
  const identifierMatch = html.match(/publicIdentifier"\s*:\s*"((?:\\.|[^"\\])+)"/);
  if (!identifierMatch) return null;
  const publicIdentifier: string = JSON.parse(`"${identifierMatch[1]}"`);
  const firstNameMatch = html.match(/firstName"\s*:\s*"((?:\\.|[^"\\])+)"/);
  const firstName: string = firstNameMatch ? JSON.parse(`"${firstNameMatch[1]}"`) : publicIdentifier;
  return {
    provider: "linkedin",
    accountId: publicIdentifier,
    username: firstName,
    profileUrl: LINKEDIN_PUBLISH_URL,
    extraData: { publicIdentifier },
  };
}
