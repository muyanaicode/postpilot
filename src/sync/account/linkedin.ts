import type { AccountInfo } from "~sync/common";
import {
  AccountProbeIndeterminateError,
  type TabExtractedAccount,
  probeOpenTabAccountDetailed,
  probeSilentTabAccountDetailed,
} from "./tab-probe-helper";

export const LINKEDIN_PUBLISH_URL = "https://www.linkedin.com/feed/?shareActive=true";

async function extractLinkedinFromPage(): Promise<TabExtractedAccount> {
  if (
    /\/(?:login|uas\/login|authwall|checkpoint|signup)/i.test(location.href) ||
    document.querySelector('input[name="session_key"], form.login__form')
  ) {
    return { loggedOut: true };
  }

  // Primary inside page context: same-origin Voyager /me API using page JSESSIONID csrf-token
  const jsessionMatch = document.cookie.match(/(?:^|;\s*)JSESSIONID="?([^";]+)"?/);
  if (jsessionMatch?.[1]) {
    const res = await fetch("/voyager/api/me", {
      credentials: "include",
      headers: {
        "csrf-token": jsessionMatch[1],
        accept: "application/vnd.linkedin.normalized+json+2.1",
      },
    }).catch(() => null);
    if (res && (res.status === 401 || res.status === 403)) {
      return { loggedOut: true };
    }
    if (res?.ok) {
      const rawText = await res.text().catch(() => "");
      if (rawText) {
        let publicIdentifier = "";
        let firstName = "";
        let lastName = "";
        let avatarUrl: string | undefined;

        try {
          const parsed = JSON.parse(rawText) as {
            included?: Array<Record<string, unknown>>;
            miniProfile?: Record<string, unknown>;
          };
          const candidates: Array<Record<string, unknown>> = [];
          if (parsed.miniProfile && typeof parsed.miniProfile === "object") {
            candidates.push(parsed.miniProfile);
          }
          if (Array.isArray(parsed.included)) {
            for (const item of parsed.included) {
              if (item && typeof item === "object") candidates.push(item);
            }
          }
          const profile = candidates.find(
            (item) => typeof item.publicIdentifier === "string" && item.publicIdentifier.trim().length > 0,
          );
          if (profile) {
            publicIdentifier = String(profile.publicIdentifier).trim();
            firstName = typeof profile.firstName === "string" ? profile.firstName.trim() : "";
            lastName = typeof profile.lastName === "string" ? profile.lastName.trim() : "";
            const picture = profile.picture as
              | {
                  rootUrl?: string;
                  artifacts?: Array<{ fileIdentifyingUrlPathSegment?: string }>;
                }
              | undefined;
            if (picture?.rootUrl && Array.isArray(picture.artifacts) && picture.artifacts.length > 0) {
              const seg = picture.artifacts[picture.artifacts.length - 1]?.fileIdentifyingUrlPathSegment;
              if (seg) avatarUrl = `${picture.rootUrl}${seg}`;
            }
          }
        } catch {
          // Fall through to regex extraction on rawText
        }

        if (!publicIdentifier) {
          const idMatch = rawText.match(/"publicIdentifier"\s*:\s*"((?:\\.|[^"\\])+)"/);
          if (idMatch?.[1]) {
            try {
              publicIdentifier = JSON.parse(`"${idMatch[1]}"`) as string;
            } catch {
              publicIdentifier = idMatch[1];
            }
          }
          const firstMatch = rawText.match(/"firstName"\s*:\s*"((?:\\.|[^"\\])+)"/);
          const lastMatch = rawText.match(/"lastName"\s*:\s*"((?:\\.|[^"\\])+)"/);
          if (firstMatch?.[1]) {
            try {
              firstName = JSON.parse(`"${firstMatch[1]}"`) as string;
            } catch {
              firstName = firstMatch[1];
            }
          }
          if (lastMatch?.[1]) {
            try {
              lastName = JSON.parse(`"${lastMatch[1]}"`) as string;
            } catch {
              lastName = lastMatch[1];
            }
          }
        }

        if (publicIdentifier) {
          const fullName = [firstName, lastName].filter(Boolean).join(" ").trim() || publicIdentifier;
          return {
            accountId: publicIdentifier,
            username: fullName,
            avatarUrl,
            profileUrl: `https://www.linkedin.com/in/${encodeURIComponent(publicIdentifier)}/`,
          };
        }
      }
    }
  }

  // Fallback: DOM profile link & name inside rendered feed shell
  const profileLink = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/in/"]')).find((a) =>
    /\/in\/([^/?#]+)/.test(a.getAttribute("href") || ""),
  );
  const slugMatch = (profileLink?.getAttribute("href") || "").match(/\/in\/([^/?#]+)/);
  const slug = slugMatch?.[1] ? decodeURIComponent(slugMatch[1]) : "";
  const domName =
    document.querySelector(".profile-card-name")?.textContent?.trim() ||
    document.querySelector(".t-16.t-black.t-bold")?.textContent?.trim() ||
    document.querySelector<HTMLImageElement>("img.global-nav__me-photo")?.getAttribute("alt")?.trim() ||
    "";
  const avatarEl = document.querySelector<HTMLImageElement>(
    "img.global-nav__me-photo, img.profile-card-profile-picture",
  );
  const username = domName || slug;
  const accountId = slug || domName;
  if (!username || !accountId) return null;
  return {
    accountId,
    username,
    avatarUrl: avatarEl?.src || undefined,
    profileUrl: slug ? `https://www.linkedin.com/in/${encodeURIComponent(slug)}/` : "https://www.linkedin.com/feed/",
  };
}

export async function getLinkedinAccountInfo(): Promise<AccountInfo | null> {
  // Step 1: Open-tab first (instant when LinkedIn is already open)
  const openOutcome = await probeOpenTabAccountDetailed(["https://www.linkedin.com/*"], extractLinkedinFromPage);
  if (openOutcome.status === "authenticated") return { ...openOutcome.account, provider: "linkedin" };
  if (openOutcome.status === "logged_out") return null;

  // Step 2: Fast logged-out short-circuit + SSR check (0 tabs when logged out or SSR matches)
  try {
    const response = await fetch("https://www.linkedin.com/feed/", {
      credentials: "include",
      redirect: "follow",
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(4_500),
    });
    const hostname = new URL(response.url).hostname;
    if (hostname !== "linkedin.com" && !hostname.endsWith(".linkedin.com")) {
      throw new AccountProbeIndeterminateError("linkedin", "unexpected_redirect_host");
    }
    if (/\/(?:login|uas\/login|authwall|checkpoint|signup)/i.test(response.url)) {
      return null;
    }
    if (response.ok) {
      const html = (await response.text()).replace(/&quot;|&#34;/g, '"');
      if (/name=["']session_key["']|name=["']session_password["']/i.test(html)) {
        return null;
      }
      const identifierMatch = html.match(/publicIdentifier"\s*:\s*"((?:\\.|[^"\\])+)"/);
      if (identifierMatch?.[1]) {
        const publicIdentifier = JSON.parse(`"${identifierMatch[1]}"`) as string;
        const firstNameMatch = html.match(/firstName"\s*:\s*"((?:\\.|[^"\\])+)"/);
        const lastNameMatch = html.match(/lastName"\s*:\s*"((?:\\.|[^"\\])+)"/);
        const firstName = firstNameMatch?.[1] ? (JSON.parse(`"${firstNameMatch[1]}"`) as string) : "";
        const lastName = lastNameMatch?.[1] ? (JSON.parse(`"${lastNameMatch[1]}"`) as string) : "";
        const fullName = [firstName, lastName].filter(Boolean).join(" ").trim() || publicIdentifier;
        return {
          provider: "linkedin",
          accountId: publicIdentifier,
          username: fullName,
          profileUrl: `https://www.linkedin.com/in/${encodeURIComponent(publicIdentifier)}/`,
          extraData: { publicIdentifier },
        };
      }
    }
  } catch (err) {
    if (err instanceof AccountProbeIndeterminateError) throw err;
    // Fall through to silent tab probe
  }

  // Step 3: Silent unfocused background tab probe to query same-origin /voyager/api/me
  const silentOutcome = await probeSilentTabAccountDetailed("https://www.linkedin.com/feed/", extractLinkedinFromPage, {
    initialDelayMs: 400,
    maxAttempts: 10,
    intervalMs: 500,
    timeoutMs: 11_000,
    probeWhileLoading: true,
  });
  if (silentOutcome.status === "authenticated") return { ...silentOutcome.account, provider: "linkedin" };
  if (silentOutcome.status === "logged_out") return null;
  throw new AccountProbeIndeterminateError("linkedin", silentOutcome.reason);
}
