export type PublicationState =
  | "queued"
  | "running"
  | "needs_review"
  | "failed"
  | "confirmed_draft"
  | "confirmed_published";

export interface PublicationTarget {
  id: string;
  platform: string;
  state: PublicationState;
  url?: string;
  tabId?: number;
  message?: string;
  reason?: string;
  attempts: number;
  updatedAt: number;
  // "extension" means the adapter observed a platform-side success signal.
  // "user" means a human checked the platform and confirmed it.
  evidence?: { source: "extension" | "user"; url?: string; timestamp: number };
  firstCommentStatus?: "pending" | "posted" | "scheduled_followup" | "skipped" | "failed";
  firstCommentReason?: string;
}

export interface PublicationTask {
  id: string;
  draftId: string;
  draftVersion: number;
  title: string;
  autoPublish: boolean;
  // Required before any target may auto-publish. It is minted when the task is
  // claimed and carried through the delivery popup.
  commitToken: string;
  createdAt: number;
  updatedAt: number;
  targets: PublicationTarget[];
}

export interface PublicationReference {
  id: string;
  draftId: string;
  draftVersion: number;
  retryFailed?: boolean;
  commitToken?: string;
  // Local API/MCP deliveries have no editor draft; they still get a durable
  // publication task so status and the target ledger keep working.
  bridge?: boolean;
  allowBridgeAutoPublish?: boolean;
  title?: string;
}

export const publicationId = (draftId: string, draftVersion: number) => `${draftId}:${draftVersion}`;
export const isConfirmed = (state: PublicationState) => state === "confirmed_draft" || state === "confirmed_published";
export const canConfirmPlatformDraft = (platform: string) => platform !== "DYNAMIC_WEBHOOK";

export function publicationState(targets: PublicationTarget[]): PublicationState | "partial" {
  if (!targets.length || targets.every((target) => target.state === "queued")) return "queued";
  if (targets.some((target) => target.state === "queued" || target.state === "running")) return "running";
  if (targets.some((target) => target.state === "needs_review")) return "needs_review";
  if (targets.every((target) => target.state === "failed")) return "failed";
  if (targets.every((target) => target.state === "confirmed_published")) return "confirmed_published";
  if (targets.every((target) => target.state === "confirmed_draft")) return "confirmed_draft";
  return "partial";
}

// Persist neither URL credentials nor query/fragment tokens in task history.
export function publicationUrl(value?: string): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
    if ((url.hostname === "youtube.com" || url.hostname.endsWith(".youtube.com")) && url.pathname === "/watch") {
      const videoId = url.searchParams.get("v")?.trim();
      if (videoId && /^[A-Za-z0-9_-]{6,32}$/.test(videoId)) {
        return `https://youtu.be/${encodeURIComponent(videoId)}`;
      }
    }
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}
