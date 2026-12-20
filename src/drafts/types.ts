import type { FileData } from "~sync/common";
import type { PublicationState } from "../../agent/core/publication";

// Draft System Types

export type DraftStatus =
  | "draft"
  | "adapted"
  | "linted"
  | "publishing"
  | "needs_review"
  | "partial"
  | "published"
  | "failed"
  | "archived";

export interface DraftVariant {
  title?: string;
  content?: string;
  tags?: string[];
  description?: string;
  keywords?: string[];
  firstComment?: string;
}

export interface PublishResult {
  platform: string;
  accountId?: string;
  accountName?: string;
  status: "success" | "draft" | "failed" | "skipped" | PublicationState;
  taskId?: string;
  targetId?: string;
  evidence?: "extension" | "user";
  message?: string;
  url?: string;
  timestamp: number;
}

export interface Draft {
  id: string;
  title: string;
  content: string;
  tags?: string[];
  contentType: "dynamic" | "article" | "video" | "podcast";
  platforms: string[];
  /** Optional multi-account selection per platform (platformName -> ConnectedAccountRecord.id[]) */
  platformAccounts?: Record<string, string[]>;
  variants: Record<string, DraftVariant>;
  status: DraftStatus;
  createdAt: number;
  updatedAt: number;
  publishedAt?: number;
  publishResults?: PublishResult[];
  publicationVersion?: number;
  version: number;
  autoSave: boolean;
  media?: FileData[];
  autoPublish?: boolean;
  format?: "markdown" | "html";
  author?: string;
  description?: string;
  category?: string;
  collectionId?: string;
  original?: boolean;
  allowComment?: boolean;
  cover?: FileData;
  horizontalCover?: FileData;
  sourceFile?: FileData;
  scheduledPublishTime?: number;
  sourceLanguage?: string;
  targetLanguages?: Record<string, string>;
  firstComment?: string;
}

export interface DraftVersion {
  id?: number;
  draftId: string;
  version: number;
  title: string;
  content: string;
  tags?: string[];
  variants: Record<string, DraftVariant>;
  createdAt: number;
  changeSummary: string;
  snapshot?: Draft;
}

export interface RecoveryState {
  id: string; // "last-edit"
  draftId: string;
  content: string;
  cursor: number;
  timestamp: number;
  snapshot?: Draft;
}
