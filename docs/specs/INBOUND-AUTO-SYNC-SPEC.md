# PostPilot Inbound Auto-Sync ("EchoSync") Specification

> **Status**: Active Implementation (`v1.1.4` / `feat/gtm-mvp-link`)
> **Owner**: PostPilot Core
> **Principles**: D-037 (Publish/Sync/Material Only), D-043 (Productize Root Capability), D-044 (9–90 Novice UX), Zero-Regression Isolation, Zero-Ban Compliance.

## 1. Goal & Non-Destructive Guarantee

Enable creators who maintain **both planned scheduled series** and **impromptu manual posts** (e.g., WeChat Personal Moments, WeCom Moments, WeChat Official Account, X, RedNote, Obsidian, iPhone Share Sheet) to publish once in their preferred origin channel and automatically fan out adapted, compliant updates to other platforms **without breaking any existing PostPilot capability**.

### Zero-Regression Isolation Boundaries
1. All inbound state lives in a dedicated `0600` atomic store `~/.postpilot/inbound-sync.json` (`postpilot.inbound-sync/v1`), strictly separate from `autonomous-queue.json`, `dom-sentinel.json`, and `connected-accounts.json`.
2. Downstream dispatch reuses existing `AutonomousDripScheduler.enqueue()`, `repurposeWithAI()`, `brand-voice.ts`, `optimal-publish-windows.ts`, `community-compliance.ts`, `material-library.ts`, and `hybrid-router.ts`. Zero existing `src/sync/*` publisher adapters are modified.
3. All inbound sources and browser passive capture default to **OFF (opt-in)** until explicitly enabled by the user.

## 2. Sync-Engine Mode Determination (`~/.agents/rules/sync-engine.md`)

- **Selected Mode**: **Single-Writer Local Authority (Append-Only Idempotency Ledger + LWW Rule Config + Monotonic Source Cursors)**.
- **Rationale**: Single-owner local Bridge (`127.0.0.1:8797`) serializes all inbound captures, rule updates, and queue enqueues; mobile iOS Shortcuts buffer through authenticated Cloud Relay (`apps/studio`) and pull cleanly into the single local authority. Multi-user offline conflict resolution (CRDT/OT) is unnecessary over-engineering.
- **Adopted LSE Invariants**:
  - Single schema SSOT (`agent/core/inbound-sync-types.ts`, `schemaVersion: 1`).
  - Bridge-serialized write authority with atomic tmp+chmod+rename persistence.
  - Monotonic per-source watermarks (`cursor`, `etag`, `lastModified`) for incremental hydration.

## 3. Source Tiers & Anti-Ban Redlines

| Tier | Sources | Mechanism | Ban Risk |
|---|---|---|---|
| **S1 · Official API & Open Feeds** | WeChat MP (`freepublish/batchget`), WeCom Customer Moments (`get_moment_list`), YouTube Atom RSS, Substack/Blog RSS, Bluesky ATProto Author Feed, Threads Official API | Incremental cursor + ETag/If-Modified-Since | Zero |
| **S2 · Local Zero-Ban Companion** | WeChat Personal Moments (`sns.db`) + `filehelper` + `favorite.db` via existing read-only WeSlack/`wechat-local-vault`; Extension Passive Publish Observer (X, RedNote, Zhihu, Weibo, WeChat MP, Jike — opt-in, open-tab submit only) | Read-only SQLite / WAL snapshot; passive event listener | Minimal |
| **S3 · Cross-Device Push / Local Files** | Universal Push Webhook (`POST /v1/ingest/capture`), iOS Shortcuts / macOS Share Sheet, Cloud Relay buffer (`apps/studio`), Obsidian/Markdown folder watcher | Authenticated HTTPS POST / local `fs.watch` | Zero |
| **S4 · Hard Forbidden** | WeChat process hooking / RPA auto-refresh; Meta (Facebook/Instagram/Threads) & LinkedIn DOM injection or background polling; high-frequency headless scraping | Hard blocked in `passive-capture-policy.ts` & `hybrid-router.ts` | Forbidden |

## 4. Five Core Safety Mechanisms

1. **Fail-Closed Privacy & PII Gate**:
   - WeChat Moments XML (`TimelineObject`) MUST explicitly verify `<private>0</private>` and empty `<groupUser>` / `<blackList>` / `<groupUserList>`. Any `private`, `group_restricted`, or `unknown` visibility is **hard-blocked**.
   - Blocks raw CN mobile numbers, secret tokens (`sk-`, `Bearer`, `lic_`, `ghp_`), and user-defined `excludeKeywords`.
   - Encrypted WeChat Moments CDN URLs (`enc_idx > 0`) are flagged transparently instead of silently uploading 403/corrupted images.
2. **3-Layer Echo & Infinite-Loop Firewall**:
   - **Origin Exclusion + Hard `maxHop = 1`**: Synced items (`hop = 1`) NEVER re-trigger outbound sync.
   - **Self-Publish Suppression**: Every PostPilot-scheduled or manual publish writes `(platform, platformWorkId, sourceHash)` into the 72h `echoLedger`.
   - **Cross-Language Dual Fingerprint**: Stores both normalized `sourceHash` + media MD5/dHash AND every AI-rewritten `variantHashes[]` under `canonicalId` so CN→EN cross-posted items cannot bounce back.
3. **3-Lane Coexistence with Scheduled Cadence**:
   - `scheduled_evergreen`: Existing planned campaigns (`priority: "normal"`).
   - `impromptu_fast`: High-priority short-cycle channels (X, Weibo, Bluesky, Threads, Jike) with `minGapMinutes` spacing so they never collide with scheduled posts or sit behind multi-day backlogs.
   - `optimal_slot`: Algorithm-window channels (RedNote, Zhihu, Douyin, Bilibili, LinkedIn) automatically placed into the next window via `optimal-publish-windows.ts`.
   - `digest_material` / `draft_only`: Precious-quota or strict-audit channels (WeChat MP, Substack, Reddit) never auto-blast short sparks — short notes accumulate into `material-library.ts`; long articles route to `draft_first`.
4. **3 Human-in-the-Loop Delivery Modes**:
   - `inbox_review` (default safe): Stage adapted previews in Sync Inbox for 1-click approve / digest / reject.
   - `grace_auto`: Configurable grace window (default 15 min) with 1-click cancel & auto-cancel if source post disappears.
   - `tag_triggered`: Only sync posts carrying explicit trigger tags (e.g. `#同步`), stripping trigger tags before outbound publish; `#原文` locks verbatim mode without AI rewriting.
5. **Full 4-Entry Surface**:
   - **Bridge HTTP** (`/v1/inbound-sync/*`, `/v1/ingest/capture`, `/v1/extension/inbound-capture`) + **Cloud Relay** (`apps/studio` `/v1/ingest/{capture,pending,ack}`)
   - **CLI** (`sync:status`, `sync:rules`, `sync:capture`, `sync:poll`, `sync:inbox`, `sync:approve`, `sync:reject`, `sync:shortcut`)
   - **MCP** (61 annotated tools: +4 `postpilot_inbound_sync_{status,rules,capture,decide}`)
   - **A2A** (27 skills 1:1 parity: +1 `inbound-auto-sync`) & **Skill** (`agent/skills/publish-skill.json`) + **Workspace UI** (`WorkspaceAutoSync.tsx`).
