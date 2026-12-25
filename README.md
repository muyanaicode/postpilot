<div align="center">

# PostPilot

[![PostPilot MCP server](https://glama.ai/mcp/servers/@muyanaicode/postpilot/badge.svg)](https://glama.ai/mcp/servers/@muyanaicode/postpilot)

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-muyanaicode-postpilot-af719316/badge.svg)](https://www.tensorblock.co/mcp/servers/github-muyanaicode-postpilot-af719316)

> **PostPilot Open Source — 18-Platform Social Publisher & Agent-First 24/7 Scheduler (`PostPilot MCP` / `CLI` / `A2A` / `Skill`)**
> **开源多平台发布浏览器扩展与智能体 24/7 自主排期引擎（Chrome / Edge, Manifest V3）**
>
> Open-Core Local Runtime (Apache-2.0) · Based on [MultiPost-Extension](https://github.com/leaper-one/MultiPost-Extension)

[User Guide / 完整使用手册](docs/USER-GUIDE.md) | [中文说明](docs/README-zh.md) | [Agent Runtime](agent/README.md) | [PostPilot MCP Skill](skills/postpilot/SKILL.md)

</div>

---

## What Is PostPilot? / 这是什么

**PostPilot** is a local-first, **PostPilot open source** Chromium extension (Manifest V3) and **18-platform social publisher** paired with an open-core 24/7 autonomous drip scheduler (`PostPilot MCP` / `CLI` / `A2A` / `Skill`). It lets creators and AI agents (Claude Code, Cursor, Codex, Antigravity) publish and stagger-schedule videos, articles, dynamics, and podcasts across the **18 core domestic & global platforms**—directly inside your signed-in browser sessions or via Official APIs, with zero screen hijacking and zero cookie uploads.

**PostPilot** 是一款本地优先、开源免费（Apache-2.0）的 **18 平台社媒发布器** 与 24/7 自主错峰排期引擎，聚焦 **中国 7 大核心渠道**（小红书、微信视频号、抖音、B 站、知乎、微博、微信公众号认证号）与 **海外 11 大核心渠道**（LinkedIn、YouTube、Instagram、Facebook Pages、Threads、Pinterest、TikTok、X、Reddit、Substack、Bluesky）。本地发布直接复用你本机浏览器已登录的真实会话，不上传密码或 Cookie。

## Canonical 18-Platform Publishing Matrix / 18 大核心渠道矩阵

| Region | Channels | Default Routing & Protection |
| --- | --- | --- |
| **CN (7)** | Xiaohongshu (`rednote`), WeChat Channels (`weixinchannel`), Douyin (`douyin`), Bilibili (`bilibili`), Zhihu (`zhihu`), Weibo (`weibo`), Certified WeChat Official Account (`weixin_mp`) | **Native Server Schedule (>2h)** on `weixinchannel`, `bilibili`, `rednote`, `douyin`; Official API (`AppID` + `AppSecret` + fixed IP) for certified `weixin_mp`. |
| **Global (11)** | LinkedIn, YouTube, Instagram, Facebook Pages, Threads, Pinterest, TikTok, X, Reddit, Substack, Bluesky | **LinkedIn Official OAuth enforced** (browser DOM injection blocked by default for account safety); **X URL Link-Tax Dodger** routes link posts to local browser or splits links into `firstComment` CTA (saves `$0.200/post` X API fee); Official API + automatic browser fallback for YouTube/Meta/TikTok/Pinterest. |

> Unmaintained long-tail adapters remain isolated behind `POSTPILOT_ENABLE_LONG_TAIL=1` for internal testing only so every documented channel stays reliable.

## Key Capabilities / 核心能力

- **PostPilot MCP & 4 Standard Agent Entrypoints (`v1.1.0`)**: Remote HTTP MCP (`https://cast.pulseagent.io/mcp`, plus `cloud:pair` / `cloud:status` / `cloud:slots` / `cloud:slot-create` / `routing:preview`), Local **PostPilot MCP** (`55` safety-annotated tools, `stdio`), CLI (`node agent/dist/cli.js --format json|yaml`), and A2A HTTP (`25` synced skills), backed by one persistent 24/7 scheduler.
- **3-Tier Hybrid Execution Router (Channel A / B / C)**:
  - **Channel A · Official Cloud API**: LinkedIn Official OAuth enforced (`fallbackToBrowser: false` by default for account safety) plus 8 global Official APIs & Certified WeChat MP API.
  - **Channel B · Local Browser Extension Pull-Worker**: Free signed-in local Chrome companion (`CloudPullClient` auto-starts inside Bridge daemon when paired).
  - **Channel C · 24/7 Cloud Static Residential IP Container**: Optional unattended cloud residential IP containers for CN 6 + Reddit + Substack + X URL posts (saving `$0.200/post` X URL API tax) with automatic offline failover when your laptop is asleep.
- **Visual Publishing Calendar & 24/7 Autonomous Drip Scheduler (`autoStagger`)**:
  - Month & 2-hour-slot Week views with drag-and-drop safe rescheduling (blocking past slots and preserving `HH:mm`) plus mathematically computed 24 solar terms and creator dates.
  - Strict 1-hour staggered slots across batches (`intervalMinutes: 60`), native schedule lead time (`≥ now + 2h5m`), At-Most-Once publish checkpointing, and platform-aware quota guards (Bilibili 7-slot rolling window, due-time direct publishing).
  - Durable APFS copy-on-write media staging preserving failed-job media and `sourceMedia` for 1-click auto-restage retries and 1-click `recoverable-paused` resume after re-login.
- **Hard Hybrid Execution Router**:
  - **LinkedIn Ban Protection**: Forces `DYNAMIC_LINKEDIN` to Official OAuth API with `fallbackToBrowser: false` by default.
  - **X URL Link-Tax Dodger**: Detects external URLs (`https://`, `www.`, bare domains) and routes link-bearing X posts to the local extension or strips URLs into `firstComment` CTA to save `$0.200/post`.
  - **CN Native-Schedule Preference**: Automatically prefers native server-side scheduled publish on `weixinchannel`, `bilibili`, `rednote`, and `douyin` when scheduled `> 2h` ahead.
- **2-Tier Material & Media Library + Brand Voice & 90-Day Style Memory**:
  - Local SHA-256 deduplicated Media Library (auto 2s video cover extraction, tags/favorites) paired with reusable Material Packs (least-used-first auto-pick & `maxUseCount` auto-archive).
  - Group-scoped Brand Voice presets and editable 90-day style memory (up to 20 concise rules) injected into AI repurposing, hooks, translation, and strict cross-platform effective limits.
- **9 Official APIs (8 Global + Certified WeChat MP) + Auto First-Comment CTA**: Local-only `0600` OAuth credentials (`~/.postpilot/official-apis.json`), proactive 10-minute token health inspection, dynamic platform option discovery, and multi-comment CTA chains that never fail an already-published main post.
- **Zero Screen Hijacking, Large-Video Streaming & Cover Studio**: Silent `focused: false` worker window, zero-copy `Blob` / chunked streaming (`media-chunk-v1`), `MM:SS` video frame scrubber, local lossless crop, and Logo/QR watermark compositing in `16:9` / `3:4` / `4:3` ratios.

## Session Persistence & Platform Lifecycles / 登录态生命周期

**Local browser side: 100% persistent. Platform server side: governed by each platform's own cookie TTL.**

| Layer / Tier | Platforms | Session Duration | How PostPilot Handles It |
| --- | --- | --- | --- |
| **Local Browser Profile** | All 18 core platforms | **Permanent locally** | Runs in your persistent browser profile—never clears cookies and pauses on `login_required` without burning retries. |
| **Tier A · Long-Lived Rolling** | YouTube, X, LinkedIn, Bilibili, Zhihu, Weibo, Instagram, Threads, Facebook | **Months to 6+ months** | Periodic scheduled visits auto-renew cookies; LinkedIn uses Official OAuth API by default. |
| **Tier B · Medium-Cycle Portals** | Douyin, Xiaohongshu (`rednote`), TikTok Studio | **~7–30 days** | Auto-pauses cleanly on re-verification; 1-click **Resume** re-staggers remaining items 1h apart. |
| **Tier C · Short-Lived Strict (WeChat)** | WeChat Channels (`channels.weixin.qq.com`) | **~1–3 days** (server limit) | Use **Native Scheduling (>2h ahead)** while signed in so Tencent servers publish after the web session expires. Certified **WeChat Official Account Articles** use Official API for **QR-free publishing**. |

Full details & anti-logout best practices: **[docs/USER-GUIDE.md](docs/USER-GUIDE.md)**.

## Quick Start / 安装、构建与 PostPilot MCP

```bash
pnpm install --frozen-lockfile
pnpm agent:build            # Build Agent runtime (Bridge / PostPilot MCP / A2A / CLI / Scheduler)
pnpm build                  # Output: build/chrome-mv3-prod
```

1. Open `chrome://extensions` (Chrome / Edge) → enable **Developer mode** → **Load unpacked** → select `build/chrome-mv3-prod`.
2. Optional 24/7 macOS background daemon:
   ```bash
   pnpm agent:daemon install-launchd
   pnpm agent:daemon status
   ```
3. Optional 3-Tier Hybrid Cloud Control pairing (Channel B Pull-Worker + Channel C 24/7 Static Residential IP):
   ```bash
   node agent/dist/cli.js cloud:pair --api-key <your-key>
   node agent/dist/cli.js cloud:status
   node agent/dist/cli.js cloud:slots
   node agent/dist/cli.js routing:preview DYNAMIC_X -c "Launch https://pulseagent.io" --has-residential-slot --offline
   ```
4. Verification suites:
   ```bash
   node --test agent/dist/tests/hybrid-router.test.js
   node scripts/verify-hybrid-cloud-residential.mjs
   node scripts/verify-top18-dom-health.mjs
   node scripts/verify-zero-internal-jargon.mjs
   pnpm e2e:options
   ```

## Glama MCP Server

[![PostPilot MCP server](https://glama.ai/mcp/servers/@muyanaicode/postpilot/badge.svg)](https://glama.ai/mcp/servers/@muyanaicode/postpilot)

Explore PostPilot's **55 safety-annotated MCP tools**, inspect schemas, and check Tool Definition Quality Score online via [Glama MCP](https://glama.ai/mcp/servers/@muyanaicode/postpilot), or install directly via Official MCP Registry (`io.github.muyanaicode/postpilot`), `server.json`, `smithery.yaml`, or `gemini-extension.json`.

## Layout / 目录结构

- `src/` — Chrome MV3 extension UI, background service worker, and platform adapters (`dynamic` / `article` / `video` / `podcast`)
- `agent/` — Local Bridge (`127.0.0.1:8797`), Top-18 Registry, Hard Hybrid Router, Cloud Pull Client, 24/7 `AutonomousDripScheduler`, **PostPilot MCP** Server, A2A Server, CLI, Ed25519 DOM Recipes & Official WeChat MP engine
- `extensions/postpilot-v1/` — Clean-room MIT WXT v1 runtime with Ed25519 signed declarative DOM recipes
- `skills/postpilot/` — AI Agent Skill specification
- `docs/` — [User Guide / 使用手册](docs/USER-GUIDE.md) and localized READMEs

## AX 3.0 B2A Agentic Commerce & Ecosystem / 智能体商业生态

**PostPilot open source** is part of the open agentic distribution & **AX 3.0 B2A Agentic Commerce** ecosystem. Pair your 18-platform social publisher with edge-ready agent discovery, UCP/MCP commerce manifests, and live readiness audits:

- **AX 3.0 Readiness & B2A Commerce (English)**: [pulseagent.io](https://pulseagent.io) · [Site Audit](https://pulseagent.io/audit) · [Leaderboard](https://pulseagent.io/leaderboard) · [Remote AX MCP](https://pulseagent.io/api/ax/mcp) · [AX 3.0 Edge Commerce Starter](https://github.com/muyanaicode/ax3-edge-commerce-starter)
- **Cloud Workspace & Commercial Options**: [console.pulseagent.io](https://console.pulseagent.io) · [中文云端工作台](https://console.paibaowork.com) · [paibaowork.com](https://paibaowork.com)

Local **PostPilot** runtime stays free under **Apache-2.0**; cloud workspaces and AX 3.0 tooling are optional enhancements and never required for local publishing.

PostPilot 是开源免费的本地发布运行时（Apache-2.0），与 **AX 3.0 B2A 智能体商业生态** 互通：前往 [pulseagent.io](https://pulseagent.io) 免费检测站点 AX 3.0 就绪度（UCP / MCP / WebMCP / 确定性报价写路径），或参考 [ax3-edge-commerce-starter](https://github.com/muyanaicode/ax3-edge-commerce-starter) 在 5 分钟内将边缘站点升级为可交易的智能体节点。

## Upstream & License / 上游与许可

- Forked from [leaper-one/MultiPost-Extension](https://github.com/leaper-one/MultiPost-Extension) under **Apache-2.0**; upstream copyright and attribution are preserved in [LICENSE](LICENSE).
