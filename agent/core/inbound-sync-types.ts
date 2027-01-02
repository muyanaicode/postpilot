/**
 * Canonical schema & contracts for PostPilot Inbound Auto-Sync Engine ("EchoSync").
 *
 * Sync-engine mode determination (`~/.agents/rules/sync-engine.md` §1):
 *   Single-owner local Bridge authority (127.0.0.1:8797) with optional authenticated Cloud Relay
 *   buffer. Uses deterministic single-writer append-only idempotency ledger + LWW rule config +
 *   monotonic source cursors (NO CRDT/OT), while adopting single-schema SSOT, Bridge-serialized
 *   transactions, and cursor-based incremental hydration.
 */

export type InboundSourceKind =
  | "wechat_moments"
  | "wechat_filehelper"
  | "wechat_favorite"
  | "wecom_moments"
  | "wechat_mp"
  | "rss_feed"
  | "youtube_rss"
  | "substack_rss"
  | "bluesky"
  | "threads_api"
  | "browser_passive"
  | "webhook_push"
  | "local_folder";

export type InboundDeliveryMode = "inbox_review" | "grace_auto" | "tag_triggered";

export type SyncLane = "impromptu_fast" | "optimal_slot" | "digest_material" | "draft_only";

export type ContentShape = "short_note" | "image_gallery" | "long_article" | "video_post" | "link_share";

export type InboundVisibility = "public" | "private" | "group_restricted" | "unknown";

export type SyncInboxItemStatus =
  | "pending_review"
  | "grace_waiting"
  | "queued"
  | "digested"
  | "rejected"
  | "cancelled"
  | "suppressed";

export interface CanonicalMediaItem {
  kind: "image" | "video" | "link_thumb";
  localPath?: string;
  url?: string;
  thumbUrl?: string;
  md5?: string;
  dHash?: string;
  mimeType?: string;
  encrypted?: boolean;
  encryptedHint?: string;
}

export interface CanonicalInboundPost {
  originPlatform: string;
  sourceKind: InboundSourceKind;
  originNativeId: string;
  authorId?: string;
  authorName?: string;
  title?: string;
  content: string;
  links: string[];
  media: CanonicalMediaItem[];
  visibility: InboundVisibility;
  visibilityRaw?: string;
  createdAt: string;
  capturedAt: string;
  sourceUrl?: string;
  rawTags?: string[];
  metadata?: Record<string, unknown>;
}

export interface SyncLineageMeta {
  canonicalId: string;
  originPlatform: string;
  originNativeId: string;
  sourceKind: InboundSourceKind;
  hop: 0 | 1;
  inboxItemId?: string;
  ruleId?: string;
}

export interface SyncSourceConfig {
  // WeChat local vault / WeSlack read-only paths
  decryptedVaultDir?: string;
  ownerWxid?: string;
  // WeCom moments
  wecomFilterType?: 0 | 1 | 2;
  wecomCreator?: string;
  // WeChat MP
  wechatMpAccountId?: string;
  // RSS / YouTube / Substack / Bluesky
  feedUrl?: string;
  channelId?: string;
  blueskyActor?: string;
  // Local Markdown / Obsidian folder
  folderPath?: string;
  // Browser passive observer
  allowedOrigins?: string[];
  // Generic poll interval (minutes, minimum 2)
  pollIntervalMinutes?: number;
}

export interface SyncRule {
  id: string;
  name: string;
  enabled: boolean;
  sourceKind: InboundSourceKind;
  sourcePlatform?: string;
  sourceConfig?: SyncSourceConfig;
  targetPlatforms: string[];
  deliveryMode: InboundDeliveryMode;
  triggerTags: string[];
  stripTriggerTags: boolean;
  verbatimTags: string[];
  verbatimDefault: boolean;
  graceWindowMinutes: number;
  minGapMinutes: number;
  digestPlatforms: string[];
  draftOnlyPlatforms: string[];
  excludeKeywords: string[];
  brandVoiceGroupId?: string;
  allowMediaPassThrough: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PreparedTargetDispatch {
  platform: string;
  lane: SyncLane;
  title: string;
  content: string;
  tags: string[];
  variantHash: string;
  complianceVerdict: "pass" | "warn" | "block";
  complianceFindings: string[];
  recommendedMode: "publish" | "draft_first" | "digest_material";
  scheduledAt?: string;
  blockedReason?: string;
  selected: boolean;
}

export interface SyncInboxItem {
  id: string;
  canonicalId: string;
  ruleId: string;
  ruleName: string;
  status: SyncInboxItemStatus;
  hop: 0;
  originPlatform: string;
  sourceKind: InboundSourceKind;
  originNativeId: string;
  createdAt: string;
  capturedAt: string;
  updatedAt: string;
  graceReleaseAt?: string;
  title: string;
  content: string;
  cleanContent: string;
  links: string[];
  media: CanonicalMediaItem[];
  sourceUrl?: string;
  contentShape: ContentShape;
  verbatim: boolean;
  triggerTagMatched?: string;
  privacyVerdict: "allow" | "block";
  privacyReasons: string[];
  targets: PreparedTargetDispatch[];
  queuedJobIds?: string[];
  materialPackId?: string;
  decisionNote?: string;
}

export interface EchoLedgerEntry {
  canonicalId: string;
  hop: 0 | 1;
  platform: string;
  nativeWorkId?: string;
  sourceHash: string;
  variantHashes: string[];
  mediaHashes: string[];
  recordedAt: string;
  sourceClient: string;
  expiresAt: string;
}

export interface InboundSourceState {
  sourceKind: InboundSourceKind;
  sourceKey: string;
  enabled: boolean;
  cursor?: string;
  etag?: string;
  lastModified?: string;
  lastPollAt?: string;
  lastSuccessAt?: string;
  lastItemAt?: string;
  lastError?: string;
  itemsCaptured: number;
}

export interface InboundAuditEntry {
  id: string;
  at: string;
  action:
    | "captured"
    | "suppressed_echo"
    | "blocked_privacy"
    | "ignored_no_tag"
    | "approved"
    | "grace_released"
    | "digested"
    | "rejected"
    | "cancelled"
    | "source_deleted_cancel";
  sourceKind: InboundSourceKind;
  originPlatform: string;
  originNativeId: string;
  canonicalId?: string;
  inboxItemId?: string;
  summary: string;
}

export interface InboundSyncStats {
  captured: number;
  suppressedEcho: number;
  blockedPrivacy: number;
  ignoredNoTag: number;
  dispatched: number;
  digested: number;
  cancelled: number;
}

export interface InboundSyncStore {
  schema: "postpilot.inbound-sync/v1";
  schemaVersion: 1;
  updatedAt: string;
  globalEnabled: boolean;
  passiveBrowserCaptureEnabled: boolean;
  rules: SyncRule[];
  inbox: SyncInboxItem[];
  echoLedger: EchoLedgerEntry[];
  sourceStates: Record<string, InboundSourceState>;
  audit: InboundAuditEntry[];
  stats: InboundSyncStats;
}

export interface IngestDecisionResult {
  outcome:
    | "enqueued_inbox"
    | "scheduled_grace"
    | "dispatched_immediately"
    | "suppressed_echo"
    | "blocked_privacy"
    | "ignored_disabled"
    | "ignored_no_rule"
    | "ignored_no_trigger_tag";
  canonicalId: string;
  reason?: string;
  item?: SyncInboxItem;
  queuedJobIds?: string[];
  materialPackId?: string;
}

export interface InboundCaptureWebhookPayload {
  originPlatform?: string;
  sourceKind?: InboundSourceKind;
  originNativeId?: string;
  title?: string;
  content: string;
  links?: string[];
  tags?: string[];
  imagePaths?: string[];
  imageUrls?: string[];
  imagesBase64?: Array<{ name?: string; mimeType?: string; data: string }>;
  videoPath?: string;
  sourceUrl?: string;
  visibility?: InboundVisibility;
  createdAt?: string;
  targetPlatforms?: string[];
  deliveryMode?: InboundDeliveryMode;
  verbatim?: boolean;
}

export interface IosShortcutBlueprint {
  schema: "postpilot.ios-shortcut/v1";
  endpointUrl: string;
  localEndpointUrl: string;
  cloudEndpointUrl: string;
  method: "POST";
  authHeader: "Authorization: Bearer <YOUR_POSTPILOT_TOKEN>";
  sampleBody: Record<string, unknown>;
  stepsZh: string[];
  stepsEn: string[];
}
