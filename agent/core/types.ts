// Agent Core Types - PostPilot Agent
// 抽象 Chrome 扩展的发布能力为 Agent 可调用的接口
import type { PlatformProfile } from "./profiles.js";
export type { PlatformProfile } from "./profiles.js";

export type ContentType = "dynamic" | "article" | "video" | "podcast";

export interface MasterContent {
  title: string;
  content: string;
  tags?: string[];
  images?: string[]; // URLs or base64
  video?: string; // URL or base64
  audio?: string; // URL or base64
  cover?: string; // URL or base64
}

export interface PlatformTarget {
  key: string; // e.g., "DYNAMIC_X", "ARTICLE_ZHIHU"
  name: string;
  profile: PlatformProfile;
}

export interface AdaptedVariant {
  title?: string;
  content?: string;
  tags?: string[];
  description?: string;
  keywords?: string[];
}

export interface PublishResult {
  platform: string;
  status: "success" | "draft" | "failed" | "skipped";
  message?: string;
  url?: string;
}

export interface PublishRequest {
  contentType: ContentType;
  master: MasterContent;
  platforms: string[];
  autoPublish?: boolean;
  variants?: Record<string, AdaptedVariant>;
}

export interface PublishResponse {
  results: PublishResult[];
  totalPlatforms: number;
  successCount: number;
  failCount: number;
}

export interface AgentSkill {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (params: Record<string, unknown>) => Promise<unknown>;
}

export interface AgentCapability {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}
