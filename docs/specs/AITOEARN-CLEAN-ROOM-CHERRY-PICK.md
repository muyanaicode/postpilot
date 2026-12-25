# AiToEarn Clean-Room Teardown & PostPilot Upgrade Specification

> **License Boundary & Strict Clean-Room Guarantee**:
> - **Reference Baseline**: `yikart/AiToEarn` at commit `625d43846ee5e1315e1177f166c9084540d075ee` (MIT core license).
> - **Strictly Excluded Assets**: Proprietary skill/plugin packs (`skills/aitoearn`, `skills/claude-plugin-aitoearn`, `skills/codex-plugin-aitoearn`) and scraped third-party holiday data (`china-calendar-events-2026.json`, originating from `wannianrili.bmcx.com`) are **100% excluded**.
> - **PostPilot License**: Apache-2.0 open-core. Zero source code, prompts, CSS, icons, schemas, or scraped datasets were copied from AiToEarn. Every upgraded capability below is specified strictly at the functional contract level and authored from scratch in clean-room TypeScript native to PostPilot.

---

## 1. Architecture Contrast: AiToEarn vs. PostPilot

| Dimension | AiToEarn (`yikart/AiToEarn`) | PostPilot (Upgraded Apache-2.0 Open-Core) |
|---|---|---|
| **Runtime & Infrastructure** | Multi-container Docker stack: NestJS microservices + MongoDB + Redis + Next.js + S3/OSS object storage | **Zero-server `$0/mo` local-first Chrome MV3 + Node 22 launchd daemon** + atomic `0600` JSON + zero-copy APFS CoW staging |
| **Platform Coverage** | ~16 channels gated behind server-side OAuth developer apps & review queues | **112+ China & Global platforms** via 0-second signed-in browser sessions + **8 Global Official APIs** + WeChat Official Account API |
| **OAuth & Credential Custody** | Centralized server relay holding user OAuth tokens | **Strict local `0600` credential custody** (`~/.postpilot/official-apis.json`), zero plaintext token echoes, proactive 10-min pre-expiry refresh + automatic Chrome fallback |
| **Publishing Safety** | Standard queue retry; risk of duplicate publish on timeout | **At-Most-Once Publish Guard (D-043)**: `platformWorkId` checkpointing (finalize-only on retry/reap), 15-platform rolling 24h anti-shadowban caps, magic-byte media preflight & local JPEG adaptation |
| **AI & Content Intelligence** | Cloud credit billing + vendor-locked video pipelines | **Local BYOK LLM (`llm-config.json` / env) with deterministic rule fallback** — never returns `CAPABILITY_NOT_CONNECTED`, decoupled visual/caption prompts, Brand Voice & 90-day Style Memory |
| **Agent Interoperability** | Hosted MCP/SDK with external cloud dependency | **Full 4-Entrypoint Local Parity**: CLI (`--format yaml\|json`), MCP (with safety annotations + compact YAML), A2A (`agent-card.json` 24-skill parity), and `SKILL.md` |
| **Novice UX & Accessibility** | Dense multi-module SaaS admin dashboard | **9–90 Novice-Readiness (D-044)**: 5-second starter gallery (1 primary CTA + 4 templates), Baseline Widely Available `<dialog>`/`<details>`/`<search>`, zero internal jargon, zero bogus Chrome password prompts |

---

## 2. Clean-Room Capabilities Upgraded Across PostPilot

Every upgrade directly closes gaps identified in PostPilot's baseline architecture audit while respecting **D-037** (publishing/content/analytics boundary), **D-043** (root-cause productization with automated regression gates), and **D-044** (9–90 novice-ready UX).

### 2.1 Core Local Stores & Content Intelligence (`agent/core/`)

1. **Two-Tier Material & Reusable Media Library (`agent/core/material-library.ts`)**
   - Persists atomically in `<POSTPILOT_HOME>/material-library.json` (`0600`) with zero-copy APFS CoW staging (`COPYFILE_FICLONE` fallback) under `<POSTPILOT_HOME>/material-assets/`.
   - **Tier 1 (`MediaGroup` & `MediaAsset`)**: SHA-256 deduplication, media probing (`preflightMediaFile` dimensions/duration/aspect ratio), optional local `ffmpeg` 2-second auto-cover extraction, `transferMediaAssets("move" | "copy")`, and reference-counted `deleteMediaAssetsByFilter`.
   - **Tier 2 (`MaterialGroup` & `MaterialPack`)**: Reusable publishable draft packs (`title`, `content`, `tags`, `mediaIds`, `mediaPaths`, `coverPath`, `targetPlatforms`, `platformSettings`, `firstComment`, `comments`, `voicePresetId`, `useCount`, `maxUseCount`, `status`).
   - `pickOptimalMaterial({ groupId?, platform, contentType?, excludeMaterialIds? })` picks the least-used compatible active pack under `maxUseCount`; `recordMaterialUse(materialId)` increments pack + asset counters and auto-archives packs reaching `maxUseCount`.

2. **Brand Voice Presets & Editable 90-Day Style Memory (`agent/core/brand-voice.ts`)**
   - Persists atomically in `<POSTPILOT_HOME>/brand-voice.json` (`0600`).
   - `BrandVoicePreset` scoped by PostPilot's Brand Account Groups (`groupId?`): `persona`, `tone`, `audience`, `forbiddenWords[]`, `defaultCta`, `defaultSignature`, `defaultFirstComment`, `hookTemplates[]`, `promptPresets[]`.
   - Editable 90-day `StyleMemoryRule` list capped at **20 active rules** (`<=120` chars each, categories `tone | structure | visual | cta | formatting`, `enabled`, `source: "manual" | "distilled"`, `expiresAt`).
   - `distillStyleMemory(samples, opts?)` strips ephemeral promotions, prices, discounts, calendar dates, and URLs before deterministic pattern extraction (plus optional LLM refinement). `buildVoiceSystemAddendum({ groupId?, presetId?, disableMemory? })` injects structured context cleanly.

3. **AI Repurposing, Strictest Limit Intersection, Cover Solver & Subtitles (`agent/core/ai-repurpose.ts`)**
   - `calcEffectiveLimitsDetailed(platforms, mediaMeta?)`: Computes shared strictest `titleMax`, `bodyMax`, `tagMax`, `imageMax`, `videoMaxSec`, `limitedBy` attributions, and bilingual `incompatibilities[]` (`reasonZh/En`, `fixHintZh/En`).
   - `splitVisualAndCaptionPrompts(rawPrompt)` & `validateDecoupledPrompts(visualPrompt, captionPrompt)`: Enforces strict separation so image/render directives never leak into post captions and hashtag/char-limit/CTA directives never leak into cover prompts.
   - `solveCoverDimensions(aspectRatio, tier?)`: GCD-reduced exact 16px-aligned pixel solver across `1K` / `2K` / `4K`.
   - `loadLlmConfig()` / `getLlmConfigSummary()` (redacted BYOK from `POSTPILOT_LLM_*` or `0600` `llm-config.json`).
   - `repurposeWithAI(input)`: Supports all 5 modes (`adapt | repurpose | hooks | translate | plan_draft`) using BYOK LLM when configured and seamless deterministic `rule_fallback` otherwise — eliminating legacy `CAPABILITY_NOT_CONNECTED` failures.
   - `generateSrtSubtitles(mediaPath, opts?)`, `formatSrtTimestamp`, `entriesToSrt`: Path-validated local `ffmpeg` mono AAC extraction + optional multimodal LLM transcription with honest `{ ok: false, reason }` fallback.

4. **Visual Marketing Calendar & Performance Analytics Store (`agent/core/calendar-analytics.ts`)**
   - `getMarketingFestivals(startDate, endDate)`: Clean-room astronomical ecliptic-longitude calculation of all **24 solar terms** + rule-computed floating global holidays (Mother's/Father's Day, Thanksgiving, Black Friday, Cyber Monday) + curated 2025–2027 CN/Global creator dates. **Zero scraped external data.**
   - `buildCalendarView(jobs, { startDate, endDate, view: "month" | "week", groupId?, platform?, timezoneOffsetMinutes? })`: Buckets jobs into Month day grids and 12 two-hour Week slots (`00:00`–`22:00`) with status counts and festival badges.
   - Time-series `AccountMetricsSnapshot` & `WorkMetricsSnapshot` persisted in `<POSTPILOT_HOME>/analytics-snapshots.json` (`0600`) with **3-hour read cache TTL**, **1-hour per-account refresh cooldown**, and **in-flight Promise deduplication** (`runDedupedRefresh`).

5. **Mode-Aware Media Preflight & Local Image Adaptation (`agent/core/media-preflight.ts`)**
   - `resolveMediaRules(platform, mediaMode?)`: Dynamic mode-aware rules (e.g., Instagram `IMAGE`/`CAROUSEL` aspect ratio `0.8..1.91` JPG-only vs `REELS` 3–900s vs `STORIES` 3–60s; TikTok `PHOTO` 2–35 images vs `VIDEO` <=600s; Threads <=10 images / <=300s; Pinterest <=300s).
   - Bilingual structured `PublishValidationIssue` (`code`, `severity`, `field`, `messageZh`, `messageEn`, `fixHintZh`, `fixHintEn`) attached to `validateJobMediaPreflight().issues` while preserving 100% backwards-compatibility.
   - Request-scoped `MediaAdaptationCache` + `adaptMediaForPlatform(filePath, platform, opts?)`: Converts PNG/WebP → JPEG locally via macOS `sips` (with `ffmpeg` fallback) and caches by `(sha256, targetSpec)` so multi-platform batches convert once.

6. **Platform Quirk Schemas, CN Topic Offset Parser & Dynamic Option Sources (`agent/core/platform-settings.ts`)**
   - Extended schemas across X (`poll`, `made_with_ai`, `quote_tweet_id`, `reply_settings`), TikTok (`is_aigc`, `photo_cover_index` photo-only, `auto_add_music`), YouTube (`containsSyntheticMedia`, `embeddable`, `notifySubscribers`), Instagram (`mediaType`, `collaborators`, `alt_text`, `location_id`), Threads (5-mode `reply_control`, `location_id`, `alt_text`, `link_attachment`, `reply_to_id`, `quote_post_id`), Pinterest (`boardId`, `link`, `altText`), and Facebook (`content_category`, `link`, `embeddable`).
   - `parseTopicInsertionsFromBody(body)`: Extracts clean `#hashtag` titles and exact UTF-16 character offsets (ignoring URL `#fragments`) for Douyin/CN native topic insertion.
   - Dynamic option helpers (`listDynamicOptionSources`, `getDynamicOptionValues`, `createDynamicOptionValue`): Bilibili static+live partition tree (`tid`), YouTube assignable categories, Pinterest boards (list + on-the-fly create), and Threads location search.

---

### 2.2 Hybrid Official API Engine & At-Most-Once Scheduler (`agent/engines/`, `agent/bridge/`)

7. **8 Global Official APIs, Error Classifier, Proactive Health & Unified Metrics (`agent/engines/official-apis.ts`)**
   - Normalized `PlatformErrorCategory` (`auth | quota | validation | rate_limit | transient | platform_policy | unknown`) + `classifyPlatformError(status, bodyOrMessage)` (including Instagram Graph subcode `2207069` quota classification).
   - Expanded from 3 to **8 Global Official APIs** (all optional, strictly redacted summaries, `0600` local config, auto-fallback to local Chrome on auth/quota/unsupported media):
     - **YouTube Data API v3** (hardened + `updateYouTubeVideoMetadata`, `listYouTubeAssignableCategories`, account/work metrics).
     - **X API v2** (hardened with `poll`, `replySettings`, `quoteTweetId`, `madeWithAi` + account/work metrics).
     - **LinkedIn Posts API v2** (hardened + `fetchLinkedInWorkMetrics`).
     - **TikTok Content Posting API v2** (`VIDEO_TIKTOK`, `DYNAMIC_TIKTOK`: `getTikTokCreatorInfo` preflight validating `privacy_level_options`/`max_video_post_duration_sec`/creator locks, chunked video upload, Photo Mode `2..35` images, status polling, metrics).
     - **Instagram Graph API** (`DYNAMIC_INSTAGRAM`, `VIDEO_INSTAGRAM`: 2-phase container `IMAGE|CAROUSEL|REELS|STORIES`, `FINISHED` polling, `content_publishing_limit` & subcode `2207069` quota check, `collaborators`, `alt_text`, metrics).
     - **Threads Official API** (`DYNAMIC_THREADS`: 2-phase container publish, 5 `reply_control` modes, `searchThreadsLocations`, metrics).
     - **Pinterest API v5** (`DYNAMIC_PINTEREST`: URL & local `image_base64` Pin creation, `updatePinterestPin`, `listPinterestBoards`, `createPinterestBoard`, metrics).
     - **Facebook Pages Graph API** (`DYNAMIC_FACEBOOK`: text/photo/multi-photo/video Page posts, `link`, `embeddable`, actionable `emptyAccountHint` when `pageId` is unconfigured, metrics).
   - Proactive token health `checkOfficialApiHealth()` (10-min pre-expiry refresh window + single-retry on HTTP 401 before `needs_reauth`) and unified `fetchOfficialMetrics({ platform, workId?, accountId? })`.

8. **At-Most-Once Checkpointing, Stale Reaper, Calendar Reschedule & Recovery (`agent/bridge/scheduler.ts`)**
   - Extended `AutonomousQueueJob` with `platformWorkId?`, `linkStatus?`, `linkMeta?`, `materialId?`, `voicePresetId?`, and `lastUpdatedAt?`.
   - `checkpointWorkId(jobId, platformWorkId, linkMeta?)` + `reapStaleRunningJobs(staleCutoffMs = 30 * 60_000)`: Jobs with a persisted `platformWorkId` perform **finalize/verify ONLY** across `tick()`, `load()`, and stale reaping — **never re-uploading or double-publishing**. Stale running jobs without `platformWorkId` strictly pause into `paused_human_action` (`publish_outcome_uncertain`) without resetting `attempts`.
   - `rescheduleJob(jobId, newScheduledAtIso, { preserveTimeOfDay? })`: Rejects past timestamps, enforces 125-min lead time on native-schedule platforms, refuses `running`/`completed`/`cancelled` jobs.
   - `updatePublishedJob(jobId, patch)`: Post-publish metadata edits on completed YouTube/Pinterest jobs with honest `POST_PUBLISH_UPDATE_UNSUPPORTED` on others.
   - `getRecoverablePausedSummary(onlinePlatforms)`: Groups re-logged-in paused jobs for 1-click resume while strictly excluding `publish_outcome_uncertain` jobs.

---

### 2.3 Four-Entrypoint Hub & Novice-Ready Extension UI

9. **Four-Entrypoint Parity (`agent/bridge/{server,client}.ts`, `agent/cli.ts`, `agent/mcp/server.ts`, `agent/a2a/{server.ts,agent-card.json}`, `skills/postpilot/SKILL.md`)**
   - Full Bridge HTTP surface on `:8797` for Materials, Media Library, Brand Voice, Style Memory, AI Repurpose/Subtitles, Effective Limits, Calendar, Reschedule, Post-Publish Update, Recoverable Paused Summary, Performance Analytics Snapshots/Refresh, Official API Health, and Dynamic Platform Options.
   - CLI colon commands + `--format yaml|json` compact output; MCP tools with `readOnlyHint`/`destructiveHint`/`idempotentHint` annotations and compact YAML output; A2A `agent-card.json` synchronized to 100% parity with all 24 runtime skills.

10. **Chrome Extension UI (`src/postpilot/{cover-design,platform-limits}.ts`, `src/options/{WorkspaceCalendar,WorkspaceMaterials,WorkspaceStarterGallery,Workspace,WorkspaceDetails,WorkspaceAgents,WorkspaceSettings}.tsx`)**
    - Upgraded `cover-design.ts` with 16px pixel solver, interactive `MM:SS` video frame scrubber, and local Canvas/OffscreenCanvas crop + logo/QR/text watermark compositor.
    - Client-side 40-platform `calcEffectiveLimitsDetailed`, decoupled prompt helpers, and click-to-jump `ErrorSummaryBanner`.
    - Responsive `WorkspaceCalendar` (Month 7-col grid, 2-hour Week grid, `<768px` Day Agenda collapse, optimistic HTML5 DnD reschedule with rollback, toggleable astronomical solar-term/festival overlay).
    - Two-tab `WorkspaceMaterials` (Material Packs & Media Library + Brand Voice & 90-Day Style Memory) using native Baseline `<dialog>`, `<details>`, `<search>`.
    - 5-second `WorkspaceStarterGallery` (1 primary CTA + 4 bilingual templates), 8-provider Official API panel, Pause-to-Fix Auto-Resume banner, and `.pp-secret-input` masked non-password fields (eliminating Chrome Save Password popups) while preserving `WorkspaceAgents` Panel 1 strictly 2 buttons, zero hex in TSX, zero internal jargon, and zero EN CJK characters.

---

## 3. Explicit REJECT List (Anti-Bloat, D-037 Boundary & License Hygiene)

The following AiToEarn patterns and assets are **intentionally rejected** and must never enter PostPilot:

1. **Heavy Server Infrastructure (MongoDB / Redis / NestJS / Docker Compose / Mandatory S3-OSS)**: PostPilot stays a zero-server, `$0/mo` local-first Chrome MV3 + Node 22 runtime.
2. **Sales, DM Inbox, Comment-to-DM Lead Capture, Auto-Follow, Auto-Like & Engagement-Farm Spam**: Strictly outside PostPilot's publishing/content/analytics scope under **D-037 / D-039** (sales outreach belongs strictly to Sales Agent).
3. **Centralized Server Relay OAuth Token Custody**: Violates local-first privacy and `credentials.md` isolation; PostPilot stores user OAuth credentials strictly locally (`0600`) with zero plaintext echo.
4. **Vendor-Locked Paid Video/AI Pipelines (e.g., Volcengine Aideo)**: PostPilot stays model-agnostic (OpenAI-compatible BYOK + local `ffmpeg`/`sips`/Canvas + deterministic rule fallback).
5. **Proprietary Skill & Plugin Packs (`skills/{aitoearn,claude-plugin-aitoearn,codex-plugin-aitoearn}`)**: Excluded by license boundary; PostPilot authors its own Apache-2.0 `SKILL.md` and `publish-skill.json`.
6. **Scraped Holiday Datasets (`china-calendar-events-2026.json` / `wannianrili.bmcx.com`)**: Replaced by clean-room mathematical astronomical solar-term calculation and curated marketing dates.
7. **Heavy Third-Party UI Libraries (Ant Design / FullCalendar / Moment)**: Replaced by zero-dependency Baseline Widely Available HTML/CSS (`<dialog>`, `<details>`, `<search>`, CSS Grid, HTML5 Drag-and-Drop).

---

## 4. Automated Verification Gate

All upgraded capabilities and clean-room invariants are continuously enforced by `scripts/verify-aitoearn-cherry-pick.mjs` (running against an isolated temporary `POSTPILOT_HOME` with zero mutation to live `~/.postpilot/`), alongside existing gates:
- `scripts/verify-at-most-once-publish-guard.mjs` (6 At-Most-Once invariants)
- `scripts/verify-autonomous-scheduler.mjs` (16 scheduler & official API scenarios)
- `scripts/verify-media-preflight.mjs` (16 media validation scenarios)
- `scripts/verify-platform-rate-limits.mjs` (4 rate-limit & multi-day spacing scenarios)
- `scripts/verify-postiz-cherry-pick.mjs` (7 Postiz contract scenarios)
- `scripts/verify-zero-internal-jargon.mjs` & `pnpm e2e:options` (87+ UI & D-044 novice-readiness checks)
