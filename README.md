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

- **4 Standard Agent Entrypoints (`v1.1.0`)**: Cloud Remote HTTP MCP (30-second 2-button setup), Local MCP (`52` safety-annotated tools, `stdio`), CLI (`node agent/dist/cli.js` with `--format json|yaml`), and A2A HTTP (`24` synced skills), backed by one persistent 24/7 scheduler.
- **Visual Publishing Calendar & 24/7 Autonomous Drip Scheduler (`autoStagger`)**:
  - Month & 2-hour-slot Week views with drag-and-drop safe rescheduling (blocking past slots and preserving `HH:mm`) plus mathematically computed 24 solar terms and creator dates.
  - Strict 1-hour staggered slots across batches (`intervalMinutes: 60`), native schedule lead time (`≥ now + 2h5m`), At-Most-Once publish checkpointing, and platform-aware quota guards (Bilibili 7-slot rolling window, Kuaishou 24h cap, due-time direct publishing).
  - Durable APFS copy-on-write media staging preserving failed-job media and `sourceMedia` for 1-click auto-restage retries and 1-click `recoverable-paused` resume after re-login.
- **2-Tier Material & Media Library + Brand Voice & 90-Day Style Memory**:
  - Local SHA-256 deduplicated Media Library (auto 2s video cover extraction, tags/favorites) paired with reusable Material Packs (least-used-first auto-pick & `maxUseCount` auto-archive).
  - Group-scoped Brand Voice presets and editable 90-day style memory (up to 20 concise rules, auto-distilled without one-off promos/dates) injected into AI repurposing, hooks, translation, and strict cross-platform effective limits.
- **9 Official APIs (8 Global + Certified WeChat MP) + Automatic Browser Fallback**: Optionally store local-only `0600` OAuth credentials (`~/.postpilot/official-apis.json`) for **YouTube, LinkedIn, X, TikTok, Instagram, Threads, Pinterest, and Facebook** plus **Certified WeChat Official Account API** — with proactive 10-minute token health inspection, dynamic platform option discovery, and automatic zero-penalty fallback to your signed-in local browser whenever unconfigured or rate-limited.
- **Auto First-Comment CTA (`firstComment`) & Multi-Comment Chains**: Keep external links out of main post copy to avoid feed throttling—PostPilot automatically posts first-comment CTAs right after publish or at scheduled go-live time without ever failing a succeeded main post.
- **Zero Screen Hijacking, Large-Video Streaming & Cover Scrubber/Crop/Watermark Studio**: Silent `focused: false` worker window, zero-copy `Blob` / chunked streaming (`media-chunk-v1`), plus `MM:SS` video frame scrubber, local lossless crop, and Logo/QR watermark compositing in 16:9 / 3:4 / 4:3 ratios.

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
