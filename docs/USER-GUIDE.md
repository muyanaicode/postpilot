# PostPilot 使用手册 / User Guide (v1.1.0)

> 面向 AI 智能体与多平台创作者的本地优先发布扩展与 24/7 自主错峰排期引擎（Chrome / Edge, Manifest V3）
> Local-first, agent-ready multi-platform publishing browser extension & 24/7 autonomous drip scheduler (`v1.1.0`).

---

## 目录 / Contents

- [一、快速安装与四协议接入（中文）](#一快速安装与四协议接入)
- [二、v1.1.0 核心创作与排期能力（日历 / 素材库 / 品牌人设 / 封面工作台）](#二v110-核心创作与排期能力)
- [三、24/7 自主错峰排期、9 大官方 API 双轨回退与三层自动化边界](#三247-自主错峰排期9-大官方-api-双轨回退与三层自动化边界)
- [四、浏览器登录态持久机制与各平台会话有效期（核心必读）](#四浏览器登录态持久机制与各平台会话有效期核心必读)
- [五、保持登录态最久不掉线的最佳实践与自助排查](#五保持登录态最久不掉线的最佳实践与自助排查)
- [六、云端与商业生态（开源互相导流）](#六云端与商业生态开源互相导流)
- [English User Guide (v1.1.0)](#english-user-guide)

---

## 一、快速安装与四协议接入

### 1. 构建并加载浏览器扩展

```bash
pnpm install --frozen-lockfile
pnpm agent:build      # 构建本地 Agent / MCP / A2A / CLI / 24/7 调度器
pnpm build            # 构建 Chrome MV3 扩展 -> build/chrome-mv3-prod
```

在 Chrome / Edge 地址栏打开 `chrome://extensions` → 开启右上角 **「开发者模式」** → 点击 **「加载已解压的扩展程序」** → 选择 `build/chrome-mv3-prod`。

### 2. 两种接入 AI 智能体的方式（四大标准协议全对齐）

1. **云端远程 MCP（30 秒零配置，2 按钮即用，推荐）**：
   - 打开 PostPilot 扩展 → 进入 **「智能体中心」** → 点击 **「复制接入指令」** → 粘贴发给 Claude Code / Cursor / Codex / Antigravity / 豆包工作等 AI 助手 → 点击 **「检测连接」**。
2. **开源本机 24/7 常驻守护（永久免费，Apache-2.0）**：
   ```bash
   pnpm agent:daemon install-launchd   # macOS 后台常驻，重启自动拉起
   pnpm agent:daemon status
   ```
   同时开放全部四种标准智能体入口：
   - **Local MCP (`stdio`)**：**52 个**带 `readOnlyHint` / `destructiveHint` / `idempotentHint` 安全注解的工具，支持 `json` / `yaml` 输出。
   - **A2A HTTP (`:8796/.well-known/agent.json`)**：**24 个**与智能体卡片 1:1 同步的标准技能。
   - **CLI (`node agent/dist/cli.js`)**：全功能命令行，原生支持 `--format json|yaml` 节省模型上下文 token。
   - **Agent Skill (`skills/postpilot/SKILL.md` / `agent/skills/publish-skill.json`)**：标准技能契约与快速调用指引。

---

## 二、v1.1.0 核心创作与排期能力

### 1. 可视化发布日历（Visual Publishing Calendar）
- **月视图 + 2 小时槽周视图**：在 **「智能体中心」** 或 **「草稿箱 → 日历」** 切换可视化排期日历，一目了然掌握各渠道未来发布节奏。
- **拖拽安全改期**：直接将卡片拖到目标日期或时间槽即可调整排期，自动保留原 `HH:mm` 时分、拦截过去时间点与未满足原生定时提前量（`≥ now + 2h5m`）的操作，已发布内容严格锁定不可误改。
- **洁净室天文二十四节气与营销日历开关**：内置纯天文算法计算的 2025–2027 二十四节气与国内外创作者节点，支持一键开启或隐藏。

### 2. 两层本地素材与媒体库（2-Tier Material & Media Library）
- **第一层 · 本地媒体库（Media Library）**：所有媒体按 **SHA-256 去重**并在 macOS APFS 上采用零额外空间占用的 `COPYFILE_FICLONE` 暂存；导入视频自动抽取 2 秒封面缩略图，支持标签、收藏、按组移动/复制与条件筛选删除。
- **第二层 · 可复用素材包（Material Packs）**：将文案、标签、封面、视频与目标平台打包复用；支持 **最少使用优先（`pickOptimalMaterial`）** 自动选包，并可设置 `maxUseCount` 上限，达上限自动归档防重复刷屏。

### 3. 品牌人设与 90 天风格记忆（Brand Voice & 90-Day Style Memory）
- **按品牌/客户分组配置人设模板**：为不同账号矩阵独立设置人设、口吻、目标受众、禁用词、默认 CTA 与默认首评文案。
- **90 天风格记忆（最多 20 条可编辑规则）**：支持从近 90 天高表现内容自动提炼可复用表达习惯，并自动剥离一次性促销价、折扣码、具体日期与临时外链；每条规则 ≤ 120 字，支持随时启停或单次发布临时跳过记忆（`disableMemory`）。
- **AI 一稿多发与解耦提示词**：支持 `adapt` / `repurpose` / `hooks` / `translate` / `plan_draft`（支持按来源 URL 或本地视频元数据与 2 秒抽帧结构化企划草稿）五种模式，严格解耦 **封面视觉提示词（`visualPrompt`）** 与 **正文文案提示词（`captionPrompt`）**，未配置 LLM 时自动无损降级为确定性规则引擎。

### 4. 封面抽帧 / 裁切 / 水印工作台与实时跨平台限流条
- **视频抽帧与封面合成 Studio**：内置 `MM:SS` 精确视频抽帧滑块、16px 对齐的 `16:9` / `3:4` / `4:3` / `9:16` / `1:1` 本地无损裁切，以及 **Logo 与二维码水印本地合成器**（纯浏览器本地 Canvas，不上传原图）。
- **工作台实时多平台限制条 + 5 秒新手引导**：同时勾选多个平台时，自动计算跨平台最严交集限制（标题字数、正文上限、标签数、图片数、视频时长）并高亮不兼容原因与一键修复建议；空草稿状态提供 5 秒新手模板画廊与一键跳转错误摘要条。

---

## 三、24/7 自主错峰排期、9 大官方 API 双轨回退与三层自动化边界

PostPilot 内置持久化自主排期队列，遵循 **「单飞防抢焦点 + At-Most-Once 断点防重发 + 跨平台公平调度 + 平台原生限额守卫」** 原则：

| 自动化层级 | 适用平台与行为 | 人工介入时机 |
| --- | --- | --- |
| **L3 自主排期与直发** | **抖音、小红书、B 站**（7 槽位自动滚动）、**微信视频号**（原生定时 `≥ now+2h5m` + 异步回执对账元数据 + 弹窗自动确认）、**快手**（24 小时滚动限额）、**YouTube Studio**（原生 `SCHEDULE`）、**知乎 / 微博 / X / LinkedIn / TikTok / Instagram / Threads / Pinterest / Facebook**（官方 API 或到点 1 小时 1 条直发）、**已认证微信公众号**（官方接口免扫码直发） | 仅在平台登录过期或触发安全验证时自动暂停该单平台（不阻塞其他平台），扫码后点 **「一键恢复暂停任务」** 即可按 1 小时 1 条自动错峰续跑。 |
| **L2 辅助草稿预填** | **个人未认证微信公众号**（受平台接口限制自动安全降级至浏览器草稿）、部分需人工二次确认的海外平台 | 扩展自动填好正文、封面与标签并停在编辑页，由创作者核对后点击发布。 |
| **L1 通用兜底** | 新兴渠道或页面临时大幅改版时的兜底路径 | 一键复制已适配文案 + 无损双比例封面 + 直达发布后台，保障 100% 交付。 |

### 9 大官方 API（8 家海外 + 已认证微信公众号）+ 真实浏览器自动回退
- **8 家海外官方 API**：支持 **YouTube、LinkedIn、X、TikTok、Instagram、Threads、Pinterest、Facebook**；凭据仅保存在本机 `0600` 文件 `~/.postpilot/official-apis.json`，绝不上传云端、保存后永不回显。
- **第 9 家 · 已认证微信公众号官方 API**：在 **「智能体中心 → 微信公众号官方 API」** 填入官方 `AppID` 与 `AppSecret` 并配置固定出口 IP 白名单，即可免扫码传图、建草稿并直发。
- **10 分钟预刷新健康巡检 + 401 单次重试 + 零惩罚浏览器回退**：内置 OAuth 令牌提前 10 分钟预刷新与健康检查、动态选项发现（B 站分区树、YouTube 分类、Pinterest 画板创建、Threads 地点搜索）与发后元数据更新（YouTube / Pinterest）；一旦未配置、配额/频率受限（`429`/`401`）或媒体格式受限，自动零惩罚回退至本机已登录浏览器完成发布。

### 队列安全护栏与完整生命周期管理
- **At-Most-Once 防重发断点**：已拿到远端作品 ID（`platformWorkId`）的任务在异常重启或僵死回收时仅做状态确认、绝不二次上传；未确认结果的提交自动切入人工核对暂停态，防止重复发布。
- **在线编辑、批量取消与历史回收**：支持在 **「智能体中心 → 待发与排期明细」**、CLI（`queue-update` / `queue-cancel` / `queue-purge`）与 MCP 工具中修改标题、正文、话题、排期时间与目标账号，按平台/系列批量取消，或清理终态历史并同步回收暂存媒体（失败任务媒体永不误删）。
- **跨批次严格错峰 + 15 平台单日防限流护栏**：启用 `autoStagger: true`（默认 `intervalMinutes: 60`）时自动按 `(平台, 单账号)` 错峰排队（每平台每小时最多 1 条），并内置 15 大平台 24 小时滚动安全上限：
  - **严格防降权档（单号 2–3 条/24h）**：微信公众号 `2` 篇、小红书 `3` 条、B 站 `3` 条（且原生定时同时 ≤ `7` 槽）、知乎 `3` 条、LinkedIn `3` 条、Instagram `3` 条；
  - **常规稳健档（单号 4–5 条/24h）**：快手 `4` 条、TikTok `4` 条、抖音 `5` 条、微信视频号 `5` 条、YouTube `5` 条、Facebook `5` 条；
  - **高频宽松档（单号 8–15 条/24h）**：Threads `8` 条、微博 `15` 条、X `15` 条。
- **平台时长与短标题硬规则**：抖音单条视频硬上限 **60 分钟**、快手硬上限 **15 分钟**；**微信视频号短标题（6–16 字）严禁标点或特殊符号**，PostPilot 全链路自动将小数与百分比转为纯文字（如 `0.32%` → `百分之0点32`）。
- **发布后自动首评引流（`firstComment` / 多段延迟评论链）**：外链放评论区防正文降权；主帖发出或定时生效后自动补发首评与后续延迟评论，评论异常绝不影响已成功主帖。

---

## 四、浏览器登录态持久机制与各平台会话有效期（核心必读）

**「配置好 PostPilot 后，各平台能永久保持登录态吗？」**

答案分为两层——**本机浏览器侧 100% 持久保存，但各平台服务器端有强制会话有效期（硬物理边界）**：

### 1. 本机侧（PostPilot + 独立浏览器账号空间）：永久持久化 + 同平台多账号并存
- **直接复用真实持久 Profile**：在您当前浏览器的真实用户配置目录中以静默后台标签页运行，**不开无痕窗口、绝不主动清理 Cookie / LocalStorage / IndexedDB**。刷新扩展、重启守护进程或重启电脑均完整保留登录态。
- **同平台多账号隔离空间**：点击任意平台旁的 **「+ 添加账号」** 可拉起独立隔离账号空间（`~/.postpilot/account-profiles/<slot>`），与主号互不挤下线；支持设默认主号、重命名空间、按品牌分组管理，且各账号限额独立计算。
- **三态探测与首次掉线即暂停**：慢响应或代理抖动不会误杀已登录状态；仅确认登录页/扫码/验证码时立即单平台暂停，并在重登后显示掉线重登自动恢复条。

### 2. 平台服务器侧：会话有效期三档对照

| 档位 | 典型平台 | 服务端有效期 | 实操建议与应对方式 |
| --- | --- | --- | --- |
| **第一档 · 长效自动续期** | **YouTube、X、LinkedIn、B 站、知乎、微博、Instagram、Threads、Facebook、Pinterest** | **数月～半年以上** | 保持出口 IP 相对固定、不手动退出，每次定时访问都会顺带续期 Cookie。 |
| **第二档 · 中周期复验** | **抖音创作者中心、小红书创作服务平台、快手创作者服务平台、TikTok Studio** | **约 7～30 天** | 服务端定期触发 1～4 周复验，或异地 IP 大幅跳动时弹一次扫码/短信验证。 |
| **第三档 · 短周期强管控（微信生态硬限制）** | **微信视频号助手**（`channels.weixin.qq.com`） | **约 1～3 天** | 官方未开放免扫码直发 API，网页 Session 存在腾讯服务端硬超时。**破局方案**：趁在线时用 PostPilot **原生定时**批量写入未来槽位，排入后台后即使网页过期腾讯服务器也会准时发表。 |

---

## 五、保持登录态最久不掉线的最佳实践与自助排查

1. **固定代理出口节点**：运行海外平台（Meta 系、X、TikTok 等）尽量固定同一地区静态出口 IP，避免短时间跨国跳节点触发风控。
2. **不要清理创作者 Profile 的站点 Cookie**，也不要在浏览器内主动点退出。
3. **利用「一键恢复」集中续跑**：任一平台进入「需扫码暂停」不影响其他渠道；扫码续登后点 **「一键恢复暂停任务」**，积压任务会自动按 1 小时 1 条错峰排到未来时段。

### 常见问题
- **Q：重新构建扩展代码后，如何让浏览器加载最新构建？**
  - 打开 `chrome://extensions` 点击 PostPilot 刷新图标（↻），或运行 `node agent/dist/cli.js extension-reload` 一键热重载。
- **Q：发完一个系列后磁盘空间会被暂存视频占满吗？**
  - **不会**。macOS APFS 上采用零空间占用的 `COPYFILE_FICLONE` 克隆，且媒体库按 SHA-256 去重，任务进入「已完成」或「已取消」后自动回收不再被引用的暂存文件。

---

## 六、云端与商业生态（开源互相导流）

PostPilot 是 PulseAgent / 派宝产品家族的开源本地运行时（Apache-2.0，本地发布永久免费、不依赖云端）。如需托管云端工作台、团队额度与计费支持，可访问双语双域官方平台：

- **中文（大陆）**：[paibaowork.com](https://paibaowork.com) · [云端工作台](https://console.paibaowork.com) · [帮助中心](https://console.paibaowork.com/help) · [方案与购买](https://console.paibaowork.com/buy?product=postpilot)
- **English (Global)**：[pulseagent.io](https://pulseagent.io) · [Cloud Workspace](https://console.pulseagent.io) · [Help](https://console.pulseagent.io/help) · [Plans](https://console.pulseagent.io/buy?product=postpilot&lang=en)

---

<a id="english-user-guide"></a>

# English User Guide (v1.1.0)

## 1. Install & Connect Across All 4 Agent Entrypoints

```bash
pnpm install --frozen-lockfile
pnpm agent:build      # Build local Agent runtime (Bridge / MCP / A2A / CLI / 24/7 Scheduler)
pnpm build            # Build Chrome MV3 extension -> build/chrome-mv3-prod
```

1. Open `chrome://extensions` in Chrome or Edge, enable **Developer mode**, click **Load unpacked**, and select `build/chrome-mv3-prod`.
2. **Connect AI Assistants**:
   - **Cloud Remote HTTP MCP (30s, 2-button setup)**: Open PostPilot → **Agent Hub** → click **Copy Setup Prompt** → paste into Claude Code, Cursor, Codex, or Antigravity → click **Check Connection**.
   - **Open-Core Local 24/7 Daemon (Free Forever, Apache-2.0)**: Run `pnpm agent:daemon install-launchd` (macOS) to expose all four standard entrypoints:
     - **Local MCP (`stdio`)**: **52** safety-annotated tools (`readOnlyHint` / `destructiveHint` / `idempotentHint`) with `json` and compact `yaml` output.
     - **A2A HTTP (`:8796/.well-known/agent.json`)**: **24** synced agent skills with zero card drift.
     - **CLI (`node agent/dist/cli.js`)**: Full command-line interface with `--format json|yaml`.
     - **Agent Skill (`skills/postpilot/SKILL.md`)**: Portable skill spec for coding agents.

## 2. What's New in v1.1.0

- **Visual Publishing Calendar**: Month & 2-hour-slot Week views with drag-and-drop safe rescheduling (blocking past slots, enforcing native lead times, preserving `HH:mm`, locking published posts) plus mathematically computed 24 solar terms & creator dates.
- **2-Tier Material & Media Library**:
  - **Tier 1 Media Library**: Local SHA-256 deduplicated storage with zero-extra-space APFS clones, automatic 2s video cover extraction, tagging, favorites, group move/copy, and filter-delete.
  - **Tier 2 Material Packs**: Reusable post bundles with least-used-first auto-selection (`pickOptimalMaterial`) and `maxUseCount` auto-archiving.
- **Brand Voice & 90-Day Style Memory**: Group-scoped brand voice presets plus up to 20 editable 90-day style memory rules (auto-distilled with ephemeral promos, prices, dates, and temporary URLs stripped). Feeds into 5 AI modes (`adapt`, `repurpose`, `hooks`, `translate`, `plan_draft` with URL/video-metadata structuring and 2s thumbnail extraction), strictly decoupling `visualPrompt` from `captionPrompt` with deterministic rule fallback when no LLM is configured.
- **Cover Scrubber / Crop / Watermark Studio & Live Multi-Platform Limits Bar**: Local `MM:SS` video frame scrubber, 16px-aligned lossless cover cropping (`16:9`, `3:4`, `4:3`, `9:16`, `1:1`), Logo/QR watermark compositing, 5-second starter template gallery, jump-to-error bar, and real-time strictest cross-platform limit intersection.
- **9 Official APIs (8 Global + Certified WeChat MP) with Zero-Penalty Browser Fallback**: Optionally store local-only `0600` OAuth credentials (`~/.postpilot/official-apis.json`, never uploaded or echoed) for **YouTube, LinkedIn, X, TikTok, Instagram, Threads, Pinterest, and Facebook**, plus **Certified WeChat Official Account API** — featuring 10-minute proactive token health inspection, single-retry 401 refresh, dynamic option discovery (Bilibili partitions, YouTube categories, Pinterest boards, Threads locations), post-publish metadata updates, and automatic zero-penalty fallback to your signed-in local browser.
- **At-Most-Once Checkpointing & Auto First-Comment Chains (`firstComment`)**: Persisted `platformWorkId` checkpoints guarantee crash recovery and stale-job reaping never double-upload; external links stay in automated first comments/delayed comment chains without risking main-post throttling.

## 3. Browser Session Persistence & 3-Tier Platform Cookie Lifecycles

**Can platform sign-in sessions stay logged in forever?**

The answer has two layers: **100% persistent locally in your browser profile**, while **each platform's server enforces its own session expiration policy**:

### Layer 1 — Local Side (PostPilot + Browser Profile): 100% Persistent
- PostPilot executes inside your real, persistent browser profile in silent background tabs—it **never uses incognito windows, never creates disposable profiles, and never clears cookies or site storage**. Extension reloads, daemon restarts, and machine reboots all preserve your sessions.
- **Multi-Account Isolated Spaces & Anti-Lockout Pause Guard**: Add multiple accounts per platform in isolated local profile slots; indeterminate slow responses never falsely drop signed-in accounts, and the very first verified `login_required` / `qr_required` / `captcha_required` pauses only that channel without burning retries.

### Layer 2 — Platform Server-Side Session Lifecycles (3 Tiers)

| Tier | Platforms | Typical Server TTL | Best Practice |
| --- | --- | --- | --- |
| **Tier A · Long-Lived Rolling** | **YouTube, X, LinkedIn, Bilibili, Zhihu, Weibo, Instagram, Threads, Facebook, Pinterest** | **Months to 6+ months** | Periodic scheduled visits automatically refresh rolling cookies as long as your egress IP stays stable and you do not sign out. |
| **Tier B · Medium-Cycle Creator Portals** | **Douyin, Xiaohongshu (Rednote), Kuaishou, TikTok Studio** | **~7–30 days** | Creator portals periodically require SMS/QR re-verification every 1–4 weeks or after major IP location changes. |
| **Tier C · Short-Lived Strict Security** | **WeChat Channels** (`channels.weixin.qq.com`) | **~1–3 days** | Tencent enforces short web session TTLs and offers no official passwordless creator video API. **Workaround**: Batch-schedule upcoming videos via PostPilot's **Native Scheduling** while signed in—once scheduled, Tencent servers publish on time even after the web tab expires. |

- **Exception — Certified WeChat Official Account Articles**: Configure Official `AppID` + `AppSecret` + fixed egress IP whitelist in **Agent Hub** for **truly permanent, QR-free official API publishing**.

### Layer 3 — Habits to Maximize Session Longevity
1. **Keep a stable egress IP** (especially for Meta platforms, X, and TikTok; avoid frequent cross-country proxy hopping).
2. **Never clear cookies/site data** for your creator browser profile.
3. After signing back into any paused channel, click **Resume Paused Tasks** in **Agent Hub**—PostPilot automatically re-staggers expired slots 1 hour apart (`≥ now + 2h5m` for native-scheduled platforms) so nothing ever burst-fires.

## 4. Cloud & Commercial Ecosystem

PostPilot's local runtime stays free forever under Apache-2.0 and never requires cloud services for local publishing. For hosted cloud workspaces, managed quotas, and team billing:

- **English (Global)**: [pulseagent.io](https://pulseagent.io) · [Cloud Workspace](https://console.pulseagent.io) · [Help](https://console.pulseagent.io/help) · [Plans](https://console.pulseagent.io/buy?product=postpilot&lang=en)
- **中文（大陆）**: [paibaowork.com](https://paibaowork.com) · [云端工作台](https://console.paibaowork.com) · [帮助中心](https://console.paibaowork.com/help) · [方案与购买](https://console.paibaowork.com/buy?product=postpilot)
