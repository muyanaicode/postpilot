---
name: postpilot
description: Local-first, 4-entry (CLI / MCP / A2A / Skill) multi-platform creator studio & publishing engine for 100+ domestic and global channels — with reusable material/media library, brand voice & 90-day style memory, AI repurposing, visual calendar, 8 global official APIs + WeChat Official Account API, time-series performance analytics, and a 24/7 autonomous drip scheduler.
---

# PostPilot Agent Skill (4-Entry Creator Studio & Publishing Hub)

PostPilot lets AI assistants (Claude Code, Cursor, Codex, OpenClaw, Antigravity) prepare, adapt, schedule, publish, and analyze articles, short videos, image carousels, dynamics, and podcasts across **100+ domestic & global channels** with zero screen-focus hijacking, zero mandatory server cost, and honest L3/L2/L1 automation boundaries.

## 1. Quick 1-Paste Setup (Claude / Cursor / Codex / OpenClaw)

- **Claude Code / Cursor / Codex / OpenClaw (1-Paste Prompt)**:
  > Connect PostPilot Local MCP (`node agent/dist/mcp/server.js`) or run `npx --yes github:muyanaicode/postpilot init` to enable 24/7 local scheduling, then verify readiness by calling `postpilot_check_accounts` and `postpilot_platform_settings`.
- **Cloud Remote HTTP MCP (Zero CLI, 30 Seconds)**:
  - Open PostPilot → **「智能体中心 / Agent Hub」** → click **「复制接入指令 / Copy Setup Prompt」** → paste to your AI assistant → click **「检测连接 / Check Connection」**.
- **Open-Core Local 24/7 Daemon (Free Forever)**:
  ```bash
  pnpm agent:daemon install-launchd   # Starts local Bridge + A2A daemon
  pnpm agent:daemon status
  ```
- **4-Entry Parity**: Every capability is shared cleanly across **CLI** (`agent/dist/cli.js`, supports `--format json|yaml`), **MCP** (`agent/dist/mcp/server.js`, **55 annotated tools** with `readOnlyHint`/`destructiveHint`/`idempotentHint` safety annotations & optional `format: "yaml"`), **A2A** (**25** skills synced in `agent/a2a/agent-card.json`), and **Skill** (`agent/skills/publish-skill.json`).
- **3-Tier Hybrid Execution Engine**:
  - **Channel A (Official Cloud API)**: 8 global Official APIs + Certified WeChat Official Account API. LinkedIn is strictly locked to Channel A to prevent account fingerprint bans.
  - **Channel B (Local Browser Extension Pull-Worker)**: Free local signed-in browser companion (`CloudPullClient` auto-starts inside Bridge daemon when `~/.postpilot/cloud-runner.json` is paired with `https://cast.pulseagent.io`).
  - **Channel C (24/7 Cloud Static Residential IP Container)**: Always-on sticky residential IP slots for CN 6 (RedNote, WeChat Channels, Douyin, Bilibili, Zhihu, Weibo) + Reddit + Substack + X URL posts (saving `$0.20/post` X URL API tax), with automatic offline failover when your laptop is asleep (`hasActiveResidentialSlot && !localExtensionOnline`).

## 2. Core Studio Capabilities (Clean-Room Local-First)

1. **Two-Tier Material & Reusable Media Library** (`~/.postpilot/material-library.json`, `0600` + APFS copy-on-write staging):
   - **Media Library**: SHA-256 deduplicated images/videos/audio, dimensions/aspect-ratio/duration probing, favorite/tags, move/copy transfer, filter-delete, and automatic local `ffmpeg` 2-second video cover extraction.
   - **Material Packs**: Reusable publishable packs (`title`, `content`, `tags`, `mediaIds/mediaPaths`, `coverPath`, `targetPlatforms`, `firstComment`, `comments[]`, `maxUseCount`). `pickOptimalMaterial` selects the least-used active compatible pack; `recordMaterialUse` auto-archives packs upon hitting `maxUseCount`.
2. **Brand Voice Presets & Editable 90-Day Style Memory** (`~/.postpilot/brand-voice.json`, `0600`):
   - Group-scoped personas (`tone`, `audience`, `forbiddenWords`, `defaultCta`, `defaultSignature`, `defaultFirstComment`, `hookTemplates`, `promptPresets`).
   - Editable 90-day style rules (capped at 20 active rules, `<= 120` chars each, categories `tone|structure|visual|cta|formatting`) with one-click distillation from past posts that explicitly strips one-off promos, prices, and dates.
3. **AI Repurposing, Strict Effective Limits & SRT Subtitles**:
   - `repurposeWithAI` (`adapt | repurpose | hooks | translate | plan_draft`) injects brand voice + style memory + strictest shared platform limits (`calcEffectiveLimitsDetailed`), strictly separates cover visual prompts from caption prompts, solves exact 16px-aligned cover dimensions (`1K/2K/4K`), and seamlessly falls back to deterministic rule adaptation when no BYOK LLM is configured.
   - `generateSrtSubtitles` safely extracts mono AAC via local `ffmpeg` and calls your configured multimodal LLM (or returns a clean structured reason if unavailable).
4. **Visual Calendar, Safe Reschedule & Post-Publish Updates**:
   - Month grid and 2-hour-slot (`00:00..22:00`) Week grid with mathematically computed 24 solar terms + curated 2025–2027 CN & Global creator dates.
   - Drag-and-drop safe `rescheduleJob` (blocks past dates, enforces native schedule lead-time, preserves `HH:mm` on month drops), `updatePublishedJob` (YouTube/Pinterest official API post-publish edits), and `recoverable-paused` 1-click auto-resume summaries.
5. **8 Global Official APIs + Certified WeChat Official Account API (Hybrid Fallback)**:
   - Optional local OAuth credentials (`~/.postpilot/official-apis.json`, `0600`, strictly redacted summaries) for **YouTube, LinkedIn, X, TikTok, Instagram, Threads, Pinterest, and Facebook**, plus **Certified WeChat Official Account** (`~/.postpilot/wechat-mp.json`, direct or fixed-IP Cloud proxy).
   - Proactive 10-minute pre-expiry OAuth health inspection (`official-api:health`), 401 single-retry, dynamic platform option discovery (Bilibili `tid` tree, YouTube categories, Pinterest boards with on-the-fly creation, Threads locations), and zero-penalty automatic fallback to signed-in local Chrome whenever quotas or media limits apply.
6. **Time-Series Performance Analytics & At-Most-Once Guard**:
   - Account & work snapshots (`~/.postpilot/analytics-snapshots.json`, `0600`) with 3-hour read cache TTL, 1-hour per-account refresh cooldown, in-flight Promise deduplication, deltas vs previous snapshot, and trend series.
   - Strict At-Most-Once checkpointing (`checkpointWorkId`) prevents double-publishing on retries or stale-job recovery.

## 3. Explicit L3 / L2 / L1 Automation Boundaries

| Tier | Scope | Channels & Behavior | Human Action Required |
|---|---|---|---|
| **L3 Autonomous** | Unattended 24/7 publishing & drip scheduling | **Douyin, Xiaohongshu, Bilibili** (7-slot queue auto-drip), **WeChat Channels** (2h+ schedule + strict 6–16 char zero-punctuation short title), **Kuaishou** (rolling 24h cap), **YouTube / X / LinkedIn / TikTok / Instagram / Threads / Pinterest / Facebook** (Official API + Chrome fallback), **Zhihu / Weibo** (due-time direct), **Verified WeChat Official Account** (Official API) | Only when a session expires or risk-control triggers — scheduler pauses only that channel without blocking others; resume in 1 click once signed back in. |
| **L2 Assisted Draft** | High-fidelity pre-fill into platform editor | **Personal unverified WeChat Official Account** (`48001` API limit), draft-mode reviews | Human reviews & clicks final Publish/QR confirmation inside the opened creator tab. |
| **L1 Universal Fallback** | Any emerging or DOM-shifted channel | 1-Click Adapted Copy + Lossless Dual-Ratio Cover + Direct Open Creator Studio | Paste & publish manually — guaranteed 100% completion rate. |

## 4. Essential CLI Reference (Supports `--format json|yaml`)

```bash
# Materials & Reusable Media Library
node agent/dist/cli.js materials:list --status active --format yaml
node agent/dist/cli.js materials:save --title "Launch Pack" -c "Key takeaways..." --integrations DYNAMIC_REDNOTE,DYNAMIC_X --max-use-count 3
node agent/dist/cli.js materials:pick VIDEO_BILIBILI
node agent/dist/cli.js media:add /abs/path/demo.mp4 --tags launch,video

# Brand Voice & 90-Day Style Memory
node agent/dist/cli.js voice:list
node agent/dist/cli.js memory:add --category structure --rule "Lead with a concrete workflow pain point in line 1."
node agent/dist/cli.js memory:distill --group brand-a

# AI Repurpose, Hooks, Translation, Effective Limits & Subtitles
node agent/dist/cli.js repurpose --title "Release v1.1.0" -c "Local-first multi-platform publishing..." -i VIDEO_WEIXINCHANNEL,DYNAMIC_X,DYNAMIC_REDNOTE --format yaml
node agent/dist/cli.js hooks --title "Multi-Platform Workflow" -c "How we eliminated double-publishing..."
node agent/dist/cli.js limits DYNAMIC_X DYNAMIC_REDNOTE VIDEO_WEIXINCHANNEL
node agent/dist/cli.js subtitles /abs/path/demo.mp4 --output /abs/path/demo.srt

# Calendar, Safe Reschedule, Post-Publish Update & Queue Operations
node agent/dist/cli.js calendar --startDate 2026-12-01 --endDate 2026-12-31 --view month
node agent/dist/cli.js queue:reschedule <jobId> --schedule "2026-12-28T10:00:00+08:00" --preserve-time
node agent/dist/cli.js posts:update <jobId> --title "Updated SEO Title" --privacy public
node agent/dist/cli.js queue:recoverable-paused

# Official APIs (8 Global + WeChat MP), Dynamic Options & Time-Series Analytics
node agent/dist/cli.js official-api:health
node agent/dist/cli.js platform-options:sources VIDEO_BILIBILI
node agent/dist/cli.js platform-options:values VIDEO_BILIBILI partitions --query 科技
node agent/dist/cli.js analytics:snapshots --days 30 --format yaml
node agent/dist/cli.js analytics:refresh VIDEO_YOUTUBE --work-id <videoId>

# 3-Tier Hybrid Cloud Control Plane & 24/7 Static Residential IP Containers
node agent/dist/cli.js cloud:pair --api-key <key> --origin https://cast.pulseagent.io
node agent/dist/cli.js cloud:status
node agent/dist/cli.js cloud:slots
node agent/dist/cli.js cloud:slot-create --channel rednote --label "Brand Main" --region cn --proxy-provider brightdata_isp
node agent/dist/cli.js routing:preview DYNAMIC_X -c "Launch https://pulseagent.io" --has-residential-slot --offline

# Discovery, Multi-Comment Chains, Draft/Schedule Toggle, Groups & 30-Day Evergreen Guard
node agent/dist/cli.js auth:status
node agent/dist/cli.js integrations:settings VIDEO_TIKTOK
node agent/dist/cli.js integrations:find-slot VIDEO_BILIBILI
node agent/dist/cli.js posts:create -c "Main post" -m "/abs/path/video.mp4" -c "Reply 1 CTA" -d 5 -t draft -i VIDEO_YOUTUBE,DYNAMIC_X
node agent/dist/cli.js posts:status <jobId> --status schedule
node agent/dist/cli.js evergreen:check --content-key "launch-post-2026" --platform DYNAMIC_X --cooldown-days 30
```

## 5. Safety & Scope Discipline

- **Local-First & Zero Secret Leakage**: OAuth/BYOK configs are persisted locally with `0600` permissions and strictly redacted in all CLI/MCP/A2A/HTTP responses.
- **Content & Analytics Scope Only**: PostPilot focuses strictly on content creation, media/material reuse, brand voice, scheduling, publishing, and performance analytics (zero automated DM/follow/like spam).
- See full bilingual guide: [docs/USER-GUIDE.md](../../docs/USER-GUIDE.md).
