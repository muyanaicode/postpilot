<div align="center">

# PostPilot

> **Agent-First 多平台发布浏览器扩展与 24/7 自主排期引擎（Chrome / Edge, Manifest V3）**
> **Agent-first multi-platform publishing browser extension & 24/7 autonomous drip scheduler**
>
> Open-Core Local Runtime (Apache-2.0) · Based on [MultiPost-Extension](https://github.com/leaper-one/MultiPost-Extension)

[User Guide / 完整使用手册](docs/USER-GUIDE.md) | [中文说明](docs/README-zh.md) | [Agent Runtime](agent/README.md) | [Agent Skill](skills/postpilot/SKILL.md)

</div>

---

## What It Is / 这是什么

PostPilot is a local-first, **Agent-First** Chromium extension (Manifest V3) paired with an open-core 24/7 autonomous drip scheduler (`MCP` / `CLI` / `A2A` / `Skill`). It lets both human creators and AI coding assistants (Claude Code, Cursor, Codex, Antigravity) publish and stagger-schedule videos, articles, dynamics, and podcasts across **100+ domestic & global platforms** directly inside your real browser sessions—with zero screen hijacking, zero cloud credential sharing, and honest automation boundaries.

PostPilot 是一款本地优先、**面向智能体（Agent-First）** 的多平台发布浏览器扩展与 24/7 自主错峰排期引擎，支持 **抖音、小红书、B 站、微信视频号、快手、知乎、微博、微信公众号、YouTube、X、LinkedIn、TikTok、Threads、Instagram、Facebook** 等 100+ 国内外渠道。所有发布直接复用你本机浏览器已登录的真实会话，不上传密码或 Cookie。

## Key Capabilities / 核心能力

- **4 Standard Agent Entrypoints**: Cloud Remote HTTP MCP (30-second 2-button setup), Local MCP (`stdio`), CLI (`node agent/dist/cli.js`), and A2A HTTP, backed by one persistent 24/7 scheduler.
- **24/7 Autonomous Drip Scheduler (`autoStagger`)**:
  - Strict 1-hour staggered slots across batches (`intervalMinutes: 60`), native schedule lead time (`≥ now + 2h5m`), automatic rollover of expired slots on retry/resume.
  - Platform-aware quota guards: Bilibili 7-slot rolling window, Kuaishou 24h rolling cap, Zhihu/Weibo/LinkedIn/X due-time direct publishing, Certified WeChat Official Account official API publishing.
  - Durable media staging (APFS copy-on-write clone) that preserves failed-job media and original `sourceMedia` for 1-click auto-restage retries.
- **Auto First-Comment CTA (`firstComment`)**: Keep external links (GitHub, landing pages, booking URLs) out of main post copy to avoid feed throttling—PostPilot automatically posts your first comment right after publish (or at scheduled go-live time) across web channels and native X reply / YouTube top-level comment / LinkedIn comment APIs, and never fails a succeeded main post if comments are restricted.
- **Hybrid Global Official APIs + Automatic Browser Fallback (`YouTube`, `LinkedIn`, `X`)**: Optionally store local-only OAuth credentials in `~/.postpilot/official-apis.json` for silent background API publishing, with automatic zero-penalty fallback to your signed-in local browser whenever unconfigured, rate-limited (`429`/`401`), or handling unsupported media formats.
- **Zero Screen Hijacking & Large-Video Streaming**: Silent `focused: false` worker window, unthrottled MV3 timers, zero profile self-forwarding loop protection, and zero-copy `Blob` / chunked streaming (`media-chunk-v1`) supporting multi-hundred-MB long videos.
- **Per-Platform Adaptation & Cover Studio**: Native copy/tag rewriting, lossless 16:9 / 3:4 / 4:3 cover generation from real video frames, and pre-flight lint checks.

## Session Persistence & Platform Lifecycles / 登录态能永久保持吗？

**Local browser side: 100% persistent. Platform server side: governed by each platform's own cookie TTL.**

| Layer / Tier | Platforms | Session Duration | How PostPilot Handles It |
| --- | --- | --- | --- |
| **Local Browser Profile** | All 100+ platforms | **Permanent locally** | Runs in your persistent browser profile—never uses incognito, never clears cookies, and pauses on first `login_required` without burning retries. |
| **Tier A · Long-Lived Rolling** | YouTube, X, LinkedIn, Bilibili, Zhihu, Weibo, Instagram, Threads, Facebook | **Months to 6+ months** | Periodic scheduled visits auto-renew cookies when egress IP stays stable. |
| **Tier B · Medium-Cycle Portals** | Douyin, Xiaohongshu (Rednote), Kuaishou, TikTok Studio | **~7–30 days** | Auto-pauses cleanly on re-verification; 1-click **Resume** re-staggers remaining items 1h apart. |
| **Tier C · Short-Lived Strict (WeChat)** | WeChat Channels (`channels.weixin.qq.com`) | **~1–3 days** (server limit) | **Tip**: Use PostPilot **Native Scheduling** while signed in—scheduled slots publish on Tencent servers even after the web session expires. For **Verified WeChat Official Account Articles**, bind Official API (`AppID` + `AppSecret` + IP whitelist) for **permanent QR-free publishing**. |

Full details & anti-logout best practices: **[docs/USER-GUIDE.md](docs/USER-GUIDE.md)**.

## Quick Start / 安装与构建

```bash
pnpm install --frozen-lockfile
pnpm agent:build            # Build Agent runtime (Bridge / MCP / A2A / CLI / Scheduler)
pnpm build                  # Output: build/chrome-mv3-prod
```

1. Open `chrome://extensions` (Chrome / Edge) → enable **Developer mode** → **Load unpacked** → select `build/chrome-mv3-prod`.
2. Optional 24/7 macOS background daemon:
   ```bash
   pnpm agent:daemon install-launchd
   pnpm agent:daemon status
   ```
3. Verification suites:
   ```bash
   node scripts/verify-bridge-media.mjs
   node scripts/verify-autonomous-scheduler.mjs
   node scripts/verify-zero-internal-jargon.mjs
   pnpm e2e:options
   ```

## Layout / 目录结构

- `src/` — Chrome MV3 extension UI, background service worker, and 100+ platform adapters (`dynamic` / `article` / `video` / `podcast`)
- `agent/` — Local Bridge (`127.0.0.1:8797`), 24/7 `AutonomousDripScheduler`, MCP Server, A2A Server, CLI, Ed25519 DOM Recipes & Official WeChat MP engine
- `extensions/postpilot-v1/` — Clean-room MIT WXT v1 runtime with Ed25519 signed declarative DOM recipes
- `skills/postpilot/` — AI Agent Skill specification
- `docs/` — [User Guide / 使用手册](docs/USER-GUIDE.md) and localized READMEs

## Cloud & Commercial Ecosystem / 云端与商业生态

PostPilot is the open-source local runtime of the PulseAgent / PaibaoWork product family. The open-core projects cross-link to the hosted bilingual platforms for teams that want managed cloud workspaces, quotas, and billing:

- **English (global)**: [pulseagent.io](https://pulseagent.io) · [Cloud Workspace](https://console.pulseagent.io) · [Help](https://console.pulseagent.io/help) · [Plans](https://console.pulseagent.io/buy?product=postpilot&lang=en)
- **中文（大陆）**: [paibaowork.com](https://paibaowork.com) · [云端工作台](https://console.paibaowork.com) · [帮助中心](https://console.paibaowork.com/help) · [方案与购买](https://console.paibaowork.com/buy?product=postpilot)

Local runtime stays free and Apache-2.0; cloud services are optional and never required for local publishing.

PostPilot 是 PulseAgent / 派宝产品家族的开源本地运行时，开源项目与双语言双域商业平台互相导流：英文 [pulseagent.io](https://pulseagent.io)、中文 [paibaowork.com](https://paibaowork.com)。本地运行时永久免费（Apache-2.0），云端工作台/额度/计费为可选增强，本地发布不依赖云端。

## Upstream & License / 上游与许可

- Forked from [leaper-one/MultiPost-Extension](https://github.com/leaper-one/MultiPost-Extension) under **Apache-2.0**; upstream copyright and attribution are preserved in [LICENSE](LICENSE).
