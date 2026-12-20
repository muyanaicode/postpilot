---
name: postpilot
description: Agent-first multi-platform publishing engine for 100+ domestic & global channels via Cloud Remote HTTP MCP, Local MCP, CLI, A2A, and a 24/7 autonomous drip scheduler with explicit L3/L2/L1 automation boundaries.
---

# PostPilot Agent Skill (Open-Core Local + Cloud Managed)

PostPilot lets AI assistants (Claude Code, Cursor, Codex, OpenClaw, Antigravity) publish and drip-schedule articles, short videos, dynamics, and podcasts across **100+ channels** with zero screen focus stealing, native per-platform copy/cover adaptation, and honest automation boundaries.

## 1. Two Ways to Connect (Zero-Friction Cloud MCP or Open-Core Local)

1. **Cloud Remote HTTP MCP (Recommended, 30 seconds)**:
   - Open PostPilot → **「智能体中心 / Agent Hub」** → click **「复制接入指令 / Copy Setup Prompt」** → paste to your AI assistant → click **「检测连接 / Check Connection」**.
   - Exposed tools (`6`): `postpilot_status`, `postpilot_list_channels`, `postpilot_stage_draft`, `postpilot_schedule_series`, `postpilot_wechat_mp_publish`, `postpilot_workspace_info`.
2. **Open-Core Local Daemon (100% Free Forever for Developers & Geeks)**:
   ```bash
   pnpm agent:daemon install-launchd   # 24/7 macOS Bridge (:8797) + A2A (:8796)
   pnpm agent:daemon status
   ```
   - Local Bridge Health: `http://127.0.0.1:8797/v1/health`
   - A2A Agent Card: `http://127.0.0.1:8796/.well-known/agent.json`

## 2. Explicit L3 / L2 / L1 Automation Boundary Contract

| Tier | Scope | Channels & Behavior | Human Action Required |
|---|---|---|---|
| **L3 Autonomous** | Unattended 24/7 publishing & drip scheduling | **Douyin, Xiaohongshu, Bilibili** (7-slot queue auto-drip), **WeChat Channels** (2h+ schedule + Wujie shadow confirmation), **Kuaishou** (rolling 24h cap), **YouTube Studio** (native `SCHEDULE`), **X**, **Zhihu / Weibo** (due-time direct), **Verified WeChat Official Account** (`draft/add` + `freepublish/submit` via official API) | Only when platform session expires (`login_required`) or risk-control triggers (`captcha_required` / `qr_required`) — scheduler auto-pauses that channel without blocking others; click **Resume** once cleared. |
| **L2 Assisted Draft** | High-fidelity pre-fill into platform editor | **Personal unverified WeChat Official Account** (`48001` API limit), **LinkedIn / Reddit / TikTok** | Human reviews & clicks final Publish/QR confirmation inside the opened creator tab. |
| **L1 Universal Fallback** | Any emerging or DOM-shifted channel | 1-Click Adapted Copy + Lossless Dual-Ratio Cover + Direct Open Creator Studio | Paste & publish manually — guaranteed 100% completion rate. |

## 3. CLI & 24/7 Autonomous Queue Commands

```bash
# Inspect channels, logged-in sessions, and automation capabilities
node agent/dist/cli.js platforms
node agent/dist/cli.js accounts
node agent/dist/cli.js matrix
node agent/dist/cli.js rate-limits

# Enqueue, inspect, update, cancel, heal, or purge autonomous queue jobs (APFS durable media clone)
node agent/dist/cli.js queue-enqueue --input series.json
node agent/dist/cli.js queue
node agent/dist/cli.js queue-update --job-id <id> --title "Updated Title" --schedule "2026-12-21T10:00:00+08:00"
node agent/dist/cli.js queue-cancel --platform VIDEO_DOUYIN
node agent/dist/cli.js queue-purge --statuses completed,cancelled
node agent/dist/cli.js queue-rebalance
node agent/dist/cli.js queue-resume
node agent/dist/cli.js queue-tick

# Multi-account management (list, connect isolated space, set default / rename space, remove)
node agent/dist/cli.js account-update --account-id <id> --default
node agent/dist/cli.js account-update --profile-id <profileId> --label "Brand Account 2"

# Certified WeChat Official Account API (direct or fixed-IP Cloud proxy)
node agent/dist/cli.js wechat-mp-config
node agent/dist/cli.js wechat-mp-publish --input article.json

# Global Official APIs (YouTube / LinkedIn / X) with automatic browser fallback & Auto First-Comment CTA
node agent/dist/cli.js official-api-config
node agent/dist/cli.js official-api-publish --input post.json --first-comment "Full repo & docs: https://github.com/..."
node agent/dist/cli.js post-comment --platform VIDEO_YOUTUBE --url "https://youtu.be/<id>" --comment "Pinned CTA link..."

# Agent Discovery, Multi-Comment Threads, Draft/Schedule Toggle, Customer Groups, Analytics & Evergreen Guard
node agent/dist/cli.js auth:status
node agent/dist/cli.js integrations:list --group brand-a
node agent/dist/cli.js integrations:groups
node agent/dist/cli.js integrations:group-assign --account-id <id> --group brand-a --label "Brand A"
node agent/dist/cli.js integrations:settings VIDEO_TIKTOK
node agent/dist/cli.js integrations:trigger VIDEO_WEIXINCHANNEL sanitizeShortTitle -d '{"title":"净利率50.7%！"}'
node agent/dist/cli.js integrations:find-slot VIDEO_BILIBILI
node agent/dist/cli.js upload /abs/path/video.mp4
node agent/dist/cli.js posts:create -c "Main post" -m "/abs/path/video.mp4" -c "Reply 1 CTA" -c "Reply 2 Docs" -d 5 -t draft -i VIDEO_YOUTUBE,DYNAMIC_X
node agent/dist/cli.js posts:status <jobId> --status schedule
node agent/dist/cli.js posts:settings <jobId> --settings '{"privacyStatus":"unlisted"}'
node agent/dist/cli.js posts:attachments <jobId> -m "/abs/path/new-cover.png"
node agent/dist/cli.js analytics:platform VIDEO_YOUTUBE -d 30
node agent/dist/cli.js analytics:post <jobId>
node agent/dist/cli.js posts:missing
node agent/dist/cli.js posts:connect <jobId> --release-id "<rid>" --url "https://youtu.be/<rid>"
node agent/dist/cli.js evergreen:check --content-key "launch-post-2026" --platform DYNAMIC_X --cooldown-days 30
node agent/dist/cli.js evergreen:record --content-key "launch-post-2026" --platform DYNAMIC_X --url "https://x.com/..."

# Reload unpacked extension after local build
node agent/dist/cli.js extension-reload
```

## 4. Why PostPilot Outperforms Legacy Browser Sync Extensions

1. **Agent-First 4-Entry Runtime**: Cloud Remote HTTP MCP + Local MCP + CLI + A2A sharing one 24/7 persistent drip scheduler (`AutonomousDripScheduler`) with cross-platform fair Round-Robin dispatch, per-`(platform, accountId)` 1h upload pacing, and 15-platform rolling 24h anti-shadowban daily safety caps (`rednote/bilibili/zhihu/linkedin/instagram: 3/day`, `kuaishou/tiktok: 4/day`, `douyin/weixinchannel/youtube/facebook: 5/day`, `threads: 8/day`, `weibo/x: 15/day`, `weixin: 2/day`).
2. **Zero Screen Hijacking & Zero Occlusion Freeze**: Dedicated `focused: false` silent worker window paired with MV3 service-worker unthrottled timers (`POSTPILOT_UNTHROTTLED_SLEEP`) and `crbug.com/1271527` cross-document redirect self-healing.
3. **True Per-Platform Adaptation**: Platform-native copy/tag/title rewriting (including strict **zero-punctuation 6–16 char** short-title sanitization for WeChat Channels `VIDEO_WEIXINCHANNEL`, rewriting `0.32%` → `百分之0点32` so Tencent's validator never blocks publishing) + lossless 3:4 & 16:9 canvas cover generation (no cropped faces/titles).
4. **Open-Core + Cloud Managed Commercial Bridge**: Local MCP/CLI/A2A/BYOK stays free forever; optional Cloud Managed Pro (`$19/mo` / `¥68/mo`), Founders Lifetime Seat Pass (`$79` / `¥299`), and Team Suite (`$79/mo` / `¥399/mo`) add hosted AI copy rewriting credits, unlimited lossless dual-ratio cover studio, fixed-IP WeChat MP API proxy, and Cloud Social Workbench.
5. **Hybrid Official API + Browser Fallback & Auto First-Comment CTA**: Configure optional OAuth credentials (`~/.postpilot/official-apis.json`, `0600`) for YouTube Data API v3, LinkedIn Posts API v2, and X API v2 for zero-browser headless publishing, with automatic zero-penalty fallback to your signed-in local Chrome whenever quotas (`429`/`403`) or media tiers block API delivery. Attach `firstComment` on any post or queue job to keep external links out of main captions and auto-post the CTA in the comment section (or automatically fire at due time for scheduled posts).

## 5. Browser Session Persistence & 3-Tier Platform Cookie Lifecycles

- **Local Profile Persistence (100% Persistent Locally)**: PostPilot runs inside your real persistent Chromium profile (never incognito, never clears cookies/storage) and pauses a channel immediately on the first `login_required` / `qr_required` signal without burning retries or triggering anti-bot lockouts.
- **Platform Server TTL Tiers**:
  1. **Long-Lived Rolling (Months to 6+ Months)**: YouTube, X, LinkedIn, Bilibili, Zhihu, Weibo, Instagram, Threads, Facebook (keep a stable egress IP).
  2. **Medium-Cycle Creator Portals (~7–30 Days)**: Douyin, Xiaohongshu, Kuaishou, TikTok Studio.
  3. **Short-Lived Strict Security (~1–3 Days)**: WeChat Channels (`channels.weixin.qq.com`) enforces short server-side web sessions with no official passwordless video API — **best practice**: batch-schedule upcoming videos into WeChat Channels' native scheduler while signed in so Tencent servers publish on time even after the web tab expires. **Verified WeChat Official Account Articles** configured with Official `AppID/AppSecret` + IP whitelist achieve **permanent QR-free API publishing**.
- Check live connected platforms & multi-account matrix: `node agent/dist/cli.js accounts`
- Connect a 2nd/Nth account on any platform in an isolated browser profile space: `node agent/dist/cli.js account-connect --platform bilibili --label "矩阵二号"`
- See full bilingual guide: [docs/USER-GUIDE.md](../../docs/USER-GUIDE.md).
