# Postiz Open-Source & SaaS Clean-Room Teardown & Cherry-Pick Blueprint

> **License Boundary (Strict Clean-Room Guarantee)**:
> Postiz (`postiz-app` and `postiz-agent` CLI) is licensed under **AGPL-3.0**, and `postiz.com` is a closed-source hosted SaaS.
> **PostPilot is Apache-2.0.** Zero source code, prompts, CSS, icons, or schemas are copied from Postiz. Every capability below is specified strictly at the functional contract and ergonomic level and authored from scratch in clean-room TypeScript.

---

## 1. Four-Engine Reconnaissance Methodology

| Engine | Version | Scope Examined | Key Structural Findings |
|---|---|---|---|
| **REA** (`rea`) | `7.0.0` | Static AST & semantic graph of `postiz` CLI (`v2.0.16`, 441 files, 339 JS files, 518,776 AST nodes, 2,837 findings) and `postiz-app` Public API v1 (`3,238` AST nodes, complete syntax coverage) | Verified CLI command topology, OAuth2 device-flow endpoints (`cli-auth.postiz.com`), `/public/v1/*` request lifecycle, and local credential handling boundaries |
| **Craft Anything** (`craft-anything-cli`) | `0.7.0` | `core-target-triage` + `js-app-map` across `postiz` CLI (`27` functions, `18` commands), `postiz-app` Public API v1 (`35` REST routes), and all `38` social provider modules (`555` functions, `426` endpoints) | Mapped every provider's settings schema, dynamic discovery tools (`@Tool`), `autoPlugPost` / `autoRepostPost` patterns, `find-slot`, missing release-ID reconciliation, and media upload workflows |
| **Wigolo** (`wigolo`) | `0.3.6` | Live extraction of `postiz.com`, `postiz.com/pricing`, `github.com/gitroomhq/postiz-app`, and `github.com/gitroomhq/postiz-agent` (`117 KB` structured captures) | Confirmed latest closed-source SaaS packaging (`$29–$99/mo`, 5–100 channel caps, 7-day trial, zero permanent free tier), hosted dynamic OAuth MCP (`mcp-oauth-dynamic`), multi-agent marketplace plugins, and newest CLI verbs (`posts:attachments`, `media:list`, `clipping:*`) |
| **Crawl4AI** (`crawl4ai`) | `0.9.6` | Live documentation & site crawl of `postiz.com`, `postiz.com/pricing`, `docs.postiz.com/public-api/introduction`, and `docs.postiz.com/cli` (`246 KB` markdown + sitemap links) | Verified 32-platform API matrix (`25` custom-settings + `7` default), hourly `API_LIMIT` (`429`), `llms.txt` & `/mcp/*` surface, and mandatory cloud pre-upload friction before posting |

---

## 2. Open-Source vs. Closed-Source Postiz Teardown — And Where PostPilot Already Wins

| Dimension | Postiz Open-Source (AGPL-3.0) | Postiz Cloud SaaS (`postiz.com`) | PostPilot (Apache-2.0 Open-Core) |
|---|---|---|---|
| **Runtime & Infrastructure** | Self-hosted Docker stack: Next.js + NestJS + Prisma/Postgres + Redis + Temporal | Managed cloud (`$29/$39/$49/$99` per month; 5/10/30/100 channel caps; no free tier) | **Zero-server local Chrome MV3 + Node 22 launchd daemon (`$0/mo` forever)** + optional Cloud MCP |
| **Channel Onboarding Friction** | Must create & pass OAuth developer app review on Meta, TikTok, YouTube, LinkedIn, X (weeks/months) | Pre-approved OAuth apps, capped by paid plan tier | **0-second browser-native onboarding** using existing signed-in browser sessions + optional Official OAuth API hybrid fallback |
| **China + Global Coverage** | 30+ overseas/indie platforms; **0 domestic Chinese platforms** | Same 30+ overseas platforms; **0 domestic Chinese platforms** | **100+ platforms spanning China & Global** (Douyin, Xiaohongshu, Bilibili, WeChat Channels, WeChat Official Account API, Kuaishou, Zhihu, Weibo + YouTube, X, LinkedIn, TikTok, Instagram, Threads, Facebook) |
| **Media Upload Friction** | Mandatory 2-step `upload` to cloud URL before `posts:create` | Same mandatory cloud upload (`uploads.postiz.com`) | **Direct local file paths accepted natively** (APFS zero-copy CoW staging into `~/.postpilot/autonomous-media/`) plus optional `upload` verb for drop-in compatibility |
| **Anti-Shadowban & Quota Protection** | Static `API_LIMIT` rate limit; no native platform daily safety caps | Same server-side API throttles | **15-platform rolling 24h anti-shadowban caps**, per-account 1h pacing, Bilibili 7-slot native schedule cap, automatic human-gate pause/resume |
| **Settings Validation** | Invalid provider settings can be **silently discarded** if mismatched with media/schema | Same backend validator quirks | **Loud fail-fast schema validation** rejecting unknown keys, invalid enums, and video-vs-photo incompatibilities before queuing |

---

## 3. Seven Clean-Room Capabilities Cherry-Picked into PostPilot (Apache-2.0)

1. **Dynamic Platform Settings Schema, Anti-Footgun Guardrails & Loud Validator (`agent/core/platform-settings.ts`)**
   - Exposes machine-readable `getPlatformIntegrationSettings(platformOrKey)` across 16 core CN & Global platforms (`maxLength`, `titleMaxLength`, `tagMax`, `mediaRules`, explicit `rules[]`, strict `settingsSchema`, and callable discovery `tools[]`).
   - `validateAndMergePlatformSettings` strips legacy `__type` fields automatically, performs partial merges for `posts:settings`, and loudly rejects invalid enum values or mutually exclusive fields (e.g., TikTok `duet`/`stitch` on photo-only posts vs `auto_add_music` on video posts).
   - Supports optional cross-platform `signature` auto-append (e.g., standard CTA/hashtag footer).
2. **Multi-Comment Delayed Thread & Auto-Plug Chains (`comments[]` + `delayMinutes`)**
   - Generalizes PostPilot's `firstComment` into an ordered `comments[]` chain where each entry carries `{ content, mediaPaths?, delayMinutes?, status, commentId?, dueAtMs?, error? }`.
   - Fully backwards-compatible with `firstComment` (`comments[0]` syncs bi-directionally). Sequential follow-up comments fire automatically inside `AutonomousDripScheduler.tick()` without ever failing an already-published main post.
3. **Atomic `draft` ↔ `schedule` Queue Toggle + Attachment Replacement + Free-Slot Finder**
   - Adds `"draft"` status to `AutonomousDripScheduler` (`setJobScheduleMode(jobId, "draft" | "schedule")`) so agents can stage drafts with media intact, let humans review, and promote to `"schedule"` with one call.
   - Adds `replaceJobAttachments(jobId, mediaPaths)` (refusing invalid empty-text or media-required removals) and `findNextFreeSlot(platform, accountId, intervalMinutes)` honoring all anti-shadowban & native-schedule lead rules.
4. **Customer / Brand Account Groups (`groupId` / `groupName`)**
   - Adds brand/client grouping across `ConnectedAccountsRegistry` (`assignAccountGroup`, `listAccountGroups`, `?group=` filtering) and `AutonomousDripScheduler` (`groupId` tagging and `?group=` / `?startDate=&endDate=` filtering).
5. **Missing Release-ID Reconciliation & Analytics Contract (`{ missing: true }` Recovery Loop)**
   - Adds `posts:missing`, `posts:connect`, `analytics:platform`, and `analytics:post`.
   - Whenever a completed post lacks both `releaseId` and a direct public `resultUrl`, `analytics:post` returns `{ missing: true, hint }` matching the agent-friendly recovery protocol; calling `connectJobRelease(jobId, { releaseId, url })` links the post and automatically re-arms any follow-up comments previously skipped due to missing URL!
6. **Evergreen 30-Day Anti-Spam Recycler Ledger (`~/.postpilot/evergreen-history.json`, `0600`)**
   - Local persistent ledger tracking `(contentKey, platform)` dispatches so scheduled evergreen recycling agents never double-post the same article/video within a configurable cooldown window (default 30 days).
7. **Drop-In `postiz`-Compatible Colon CLI + Full 4-Entrypoint Parity (`CLI` / `MCP` / `A2A` / `Skill`)**
   - Ships ergonomic colon verbs (`auth:status`, `integrations:list`, `integrations:groups`, `integrations:group-assign`, `integrations:settings`, `integrations:trigger`, `integrations:find-slot`, `upload`, `posts:create` with repeatable `-c`/`-m`/`-d`/`-t`/`-i`/`--settings`/`--json`, `posts:list`, `posts:status`, `posts:settings`, `posts:attachments`, `posts:delete`, `posts:missing`, `posts:connect`, `analytics:platform`, `analytics:post`, `evergreen:check`, `evergreen:record`) mirrored across MCP tools, A2A Agent Card skills, and `SKILL.md`.

---

## 4. What We Explicitly Reject (Anti-Bloat & License Hygiene)

- **Zero AGPL-3.0 Code**: Never import or copy `@gitroom/*`, `postiz` CLI source, NestJS/Prisma/Temporal scaffolding, or OAuth provider code.
- **No Mandatory Heavy Infra**: Reject Postgres + Redis + Temporal self-host requirement; PostPilot stays a zero-dependency local JSON/APFS runtime.
- **No Mandatory Cloud Pre-Upload Gate**: Keep local paths first-class while offering `upload` as a zero-copy local staging alias.
- **No Forced Channel-Count Paywall**: Unlimited local channels and multi-account browser spaces remain free forever under Apache-2.0.
