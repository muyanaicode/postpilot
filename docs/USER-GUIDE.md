# PostPilot 使用手册 / User Guide

> 面向 AI 智能体与多平台创作者的本地优先发布扩展与 24/7 自主错峰排期引擎（Chrome / Edge / ego lite, Manifest V3）
> Local-first, agent-ready multi-platform publishing browser extension & 24/7 autonomous drip scheduler.

---

## 目录 / Contents

- [一、快速安装与接入（中文）](#一快速安装与接入)
- [二、24/7 自主错峰排期与三层自动化边界](#二247-自主错峰排期与三层自动化边界)
- [三、浏览器登录态持久机制与各平台会话有效期（核心必读）](#三浏览器登录态持久机制与各平台会话有效期核心必读)
- [四、保持登录态最久不掉线的最佳实践](#四保持登录态最久不掉线的最佳实践)
- [五、常见问题与自助排查](#五常见问题与自助排查)
- [English User Guide — Quick Start & Session Persistence](#english-user-guide)

---

## 一、快速安装与接入

### 1. 构建并加载浏览器扩展

```bash
pnpm install --frozen-lockfile
pnpm agent:build      # 构建本地 Agent / MCP / A2A / CLI / 24/7 调度器
pnpm build            # 构建 Chrome MV3 扩展 -> build/chrome-mv3-prod
```

在 Chrome / Edge / `ego lite` 地址栏打开 `chrome://extensions` → 开启右上角 **「开发者模式」** → 点击 **「加载已解压的扩展程序」** → 选择 `build/chrome-mv3-prod`。

### 2. 两种接入 AI 智能体的方式

1. **云端远程 MCP（30 秒零配置，推荐）**：
   - 打开 PostPilot 扩展 → 进入 **「智能体中心」** → 点击 **「复制接入指令」** → 粘贴发给 Claude Code / Cursor / Codex / Antigravity / 豆包工作等 AI 助手 → 点击 **「检测连接」**。
2. **开源本机 24/7 常驻守护（永久免费）**：
   ```bash
   pnpm agent:daemon install-launchd   # macOS 后台常驻，重启自动拉起
   pnpm agent:daemon status
   ```
   同时开放 **Local MCP (stdio)**、**CLI (`node agent/dist/cli.js`)**、**A2A HTTP** 与 **Skill (`skills/postpilot/SKILL.md`)** 四种标准协议入口。

---

## 二、24/7 自主错峰排期与三层自动化边界

PostPilot 内置持久化自主排期队列，遵循「单飞防抢焦点 + 跨平台公平调度 + 平台原生限额守卫」原则：

| 自动化层级 | 适用平台与行为 | 人工介入时机 |
| --- | --- | --- |
| **L3 自主排期与直发** | **抖音、小红书、B 站**（7 槽位自动滚动）、**微信视频号**（原生定时 `≥ now+2h5m` + 弹窗自动确认）、**快手**（24 小时滚动限额）、**YouTube Studio**（原生 `SCHEDULE`）、**知乎 / 微博 / X / LinkedIn**（到点 1 小时 1 条直发）、**已认证微信公众号**（官方接口免扫码直发） | 仅在平台登录过期或触发安全验证时自动暂停该单平台（不阻塞其他平台），扫码后点 **「一键恢复暂停任务」** 即可按 1 小时 1 条自动错峰续跑。 |
| **L2 辅助草稿预填** | **个人未认证微信公众号**（受平台接口限制自动安全降级至浏览器草稿）、部分需人工二次确认的海外平台 | 扩展自动填好正文、封面与标签并停在编辑页，由创作者核对后点击发布。 |
| **L1 通用兜底** | 新兴渠道或页面临时大幅改版时的兜底路径 | 一键复制已适配文案 + 无损双比例封面 + 直达发布后台，保障 100% 交付。 |

### 队列安全护栏与完整生命周期管理
- **在线编辑、批量取消与历史回收**：所有待发、等待限额、已暂停或失败任务均可在 **「智能体中心 → 待发与排期明细」**、CLI（`queue-update` / `queue-cancel` / `queue-purge`）与 MCP 工具（`postpilot_update_queue_job` / `postpilot_queue_cancel` / `postpilot_heal_queue` / `postpilot_purge_queue_history`）中修改标题、正文、话题、排期时间与目标账号，按平台/系列批量取消待发任务，或硬删除已完成/已取消的历史记录并同步回收暂存媒体。
- **投递记录与信任域名清理**：在 **「排期与回执」** 可删除单条或一键清理已结束的本地投递记录；在 **「账号与云端 AI → 已信任的网页域名」** 可随时查看并撤销外部网页的授权。
- **失败任务媒体永不误删**：仅 `completed`（已完成）与 `cancelled`（已取消）任务才会回收暂存视频/封面；失败任务永久保留暂存媒体与原始源路径（`sourceMedia`），支持一键自动重暂存重试。
- **跨批次严格错峰**：启用 `autoStagger: true`（默认 `intervalMinutes: 60`）或点击「一键恢复 / 重试失败任务」时，所有已过期槽位会自动顺延至未来空闲槽位（原生定时平台首槽 `≥ now + 2h5m`，同平台相邻槽位间隔 `≥ 60 分钟`），彻底杜绝过期扎堆直发。
- **跨平台每小时 1 条公平轮转 + 15 平台单日防限流护栏**：所有已连接平台按 `(平台, 单账号)` 独立并行推进（每平台每小时最多上传/发布 1 条，绝不 35 秒连塞触发滑块，也绝不让单个平台拖慢其他平台），并内置 15 大平台 24 小时滚动安全上限（超出自动顺延至次日同间隔槽位）：
  - **严格防降权档（单号 2–3 条/24h）**：微信公众号 `2` 篇、小红书 `3` 条、B 站 `3` 条（且原生定时同时 ≤ `7` 槽）、知乎 `3` 条、LinkedIn `3` 条、Instagram `3` 条；
  - **常规稳健档（单号 4–5 条/24h）**：快手 `4` 条、TikTok `4` 条、抖音 `5` 条、微信视频号 `5` 条、YouTube `5` 条、Facebook `5` 条；
  - **高频宽松档（单号 8–15 条/24h）**：Threads `8` 条、微博 `15` 条（平台公域推荐红线 50 条）、X `15` 条（免费号硬上限 50 条）。
  - 如在同平台接入了多个隔离账号空间，每个账号独立计算上述配额，互不抢占。
- **平台时长与短标题硬规则**：抖音单条视频硬上限 **60 分钟**、快手硬上限 **15 分钟**；超长视频（如 95 分钟原版）请投放支持长片的 B 站、视频号、小红书、知乎、微博、YouTube。**微信视频号短标题（6–16 字）严禁任何标点或特殊符号**（仅允许中文、英文字母、数字与空格），PostPilot 会在工作台体检、AI 改写、排期入队与页面填充全链路自动把小数与百分比改写为纯文字（如 `0.32%` → `百分之0点32`），并实时防错避免短标题锁死「发表」按钮。
- **发布后自动首评引流（Auto First-Comment CTA）**：在工作台、排期编辑弹窗、CLI（`--first-comment`）或 MCP（`firstComment` / `variants.<platform>.firstComment`）中填写首评文案，即可把 GitHub / 官网 / 预约链接移至评论区，避免正文外链降权；主贴发出或到点生效后自动补发首评，且评论受限绝不影响主贴成功结果。
- **海外官方 OAuth API + 真实浏览器双轨自动回退（YouTube / LinkedIn / X）**：在 **「智能体中心 → 海外官方 API 混合双轨连接器」** 或 CLI（`official-api-save` / `official-api-status` / `official-api-remove`）中可按需填写 YouTube、LinkedIn、X 官方 OAuth 凭据（仅保存在本机 `~/.postpilot/official-apis.json`，绝不上传云端、保存后永不回显）；遇到未配置、配额/频率受限（429/401）或不支持的媒体类型时，调度器会自动零惩罚回退至本机已登录浏览器完成发布。

---

## 三、浏览器登录态持久机制与各平台会话有效期（核心必读）

很多用户会问：**「配置好 PostPilot 后，各平台能永久保持登录态吗？」**

答案分为两层——**本机浏览器侧 100% 持久保存，但各平台服务器端有强制会话有效期（硬物理边界）**：

### 1. 本机侧（PostPilot + 独立浏览器账号空间）：永久持久化 + 同平台多账号并存
- **直接复用真实持久 Profile**：PostPilot 在您当前浏览器的真实用户配置目录中以静默后台标签页运行，**不开无痕窗口、绝不主动清理 Cookie / LocalStorage / IndexedDB**。无论是刷新扩展、重启守护进程还是重启电脑，本机保存的登录态都会原样保留。
- **同平台连接多个账号（独立账号空间并行常驻）**：在首屏 **「智能体中心 → 已连接平台与账号」** 或 **「渠道」** 页面，每个已连接平台后都会直接展示全部已连接账号名（含在线状态、头像、主页链接与按号发布统计）。点击任意平台旁的 **「+ 添加账号」** 即可一键拉起独立隔离浏览器账号空间（`~/.postpilot/account-profiles/<slot>`），登录第 2、第 N 个同平台账号且与主账号完全隔离、互不挤下线；多账号支持一键 **「设为默认」**、重命名独立账号空间（`account-update` / `postpilot_update_account`）与移除记录；微信公众号官方 API 亦支持同时绑定多个 AppID。工作台投递与 24/7 自主排期均可同时勾选同平台多个账号，且 B 站 7 槽位与快手日限额按单账号独立计算。
- **首次掉线即暂停，保护账号不触发风控**：适配器一旦检测到登录页、扫码弹窗或安全验证码，第 1 次就立刻将该账号切入 **「需重新扫码」** 与 **「需扫码暂停」**，不会反复盲试消耗重试次数，也不会阻塞同平台其他已登录账号。

### 2. 平台服务器侧：会话有效期三档对照

没有任何合规浏览器扩展能绕过平台服务端的 Token 过期策略。按实测规律分为三档：

| 档位 | 典型平台 | 服务端有效期 | 实操建议与应对方式 |
| --- | --- | --- | --- |
| **第一档 · 长效自动续期** | **YouTube、X、LinkedIn、B 站、知乎、微博、Instagram、Threads、Facebook** | **数月～半年以上** | 只要出口 IP 相对固定、不手动退出，每次定时访问都会顺带续期 Cookie，通常数月无需重新登录。 |
| **第二档 · 中周期复验** | **抖音创作者中心、小红书创作服务平台、快手创作者服务平台、TikTok Studio** | **约 7～30 天** | 平台服务端定期触发 1～4 周的会话复验，或异地 IP 大幅跳动时弹一次扫码/短信验证。 |
| **第三档 · 短周期强管控（微信生态硬限制）** | **微信视频号助手**（`channels.weixin.qq.com`） | **约 1～3 天** | 视频号官方未开放创作者免扫码直发 API，网页 Session 存在腾讯服务端硬超时，**无法永久免扫**。 |

### 3. 微信生态专属破局方案
- **微信视频号（原生定时批量排期法）**：趁扫码在线时，用 PostPilot 把未来数小时乃至数天的视频一次性批量写入视频号后台的 **原生定时槽位**。只要队列显示 **「已完成（已定时）」**，**即使几小时后视频号网页端会话过期，腾讯服务器到点仍会自动准时发表**。
- **微信公众号文章（真正永久免扫码）**：如拥有**已认证服务号或已认证订阅号**，在 PostPilot **「智能体中心 → 微信公众号官方 API」** 填入官方 `AppID` 与 `AppSecret` 并配置固定出口 IP 白名单，即可走微信官方接口自动传图、建草稿并直发，**真正实现永久免扫码**。（个人未认证号受微信 `48001` 权限限制，自动安全降级为浏览器草稿。）

---

## 四、保持登录态最久不掉线的最佳实践

1. **固定代理出口节点**：运行海外平台（尤其是 Meta 系 Facebook / Instagram / Threads、X 与 TikTok）时，尽量固定同一国家/地区的静态住宅出口 IP，避免短时间内跨国频繁切节点触发异地风控踢下线。
2. **不要清理浏览器站点 Cookie**：切勿对已登录创作者后台执行「清除浏览数据 / Cookie」或退出账号。
3. **利用「一键恢复」集中续跑**：当某个平台进入「需扫码暂停」时，其他已登录平台会继续正常发布；您只需在方便时打开对应平台扫码登录，回到 PostPilot **「智能体中心」** 点一次 **「一键恢复暂停任务」**，队列会自动把积压任务按 **1 小时 1 条** 错峰排到未来时段，绝不会扎堆突发。

---

## 五、常见问题与自助排查

- **Q：队列里显示「需扫码暂停」会影响其他平台吗？**
  - **不会**。调度器按平台独立隔离状态，仅暂停需要人工扫码的平台，其他已登录平台照常 24/7 自动流转。
- **Q：重新构建扩展代码后，如何让浏览器加载最新构建？**
  - 打开 `chrome://extensions`，点击 PostPilot 卡片上的刷新图标（↻）；已加载新版扩展后，也支持通过 `node agent/dist/cli.js extension-reload` 一键热重载。
- **Q：发完一个系列后磁盘空间会被暂存视频占满吗？**
  - **不会**。macOS APFS 上采用零空间占用的 `COPYFILE_FICLONE` 克隆，且任务进入「已完成」或「已取消」后会自动回收不再被引用的暂存文件。

---

<a id="english-user-guide"></a>

# English User Guide

## 1. Install & Connect

```bash
pnpm install --frozen-lockfile
pnpm agent:build      # Build local Agent runtime (MCP / CLI / A2A / 24/7 Scheduler)
pnpm build            # Build Chrome MV3 extension -> build/chrome-mv3-prod
```

1. Open `chrome://extensions` in Chrome, Edge, or `ego lite`, enable **Developer mode**, click **Load unpacked**, and select `build/chrome-mv3-prod`.
2. **Connect AI Assistants**:
   - **Cloud Remote HTTP MCP (30s)**: Open PostPilot → **Agent Hub** → click **Copy Setup Prompt** → paste into Claude Code, Cursor, Codex, or Antigravity → click **Check Connection**.
   - **Open-Core Local 24/7 Daemon (Free Forever)**: Run `pnpm agent:daemon install-launchd` (macOS) to expose Local MCP, CLI (`node agent/dist/cli.js`), and A2A with persistent drip scheduling.

## 2. Browser Session Persistence & 3-Tier Platform Cookie Lifecycles

**Can platform sign-in sessions stay logged in forever?**

The answer has two layers: **100% persistent locally in your browser profile**, while **each platform's server enforces its own session expiration policy**:

### Layer 1 — Local Side (PostPilot + Browser Profile): 100% Persistent
- PostPilot executes inside your real, persistent browser profile in silent background tabs—it **never uses incognito windows, never creates disposable profiles, and never clears cookies or site storage**. Extension reloads, daemon restarts, and machine reboots all preserve your sessions.
- **Anti-Lockout Pause Guard**: On the very first `login_required`, `qr_required`, or `captcha_required` signal, PostPilot pauses only that channel without burning retries or triggering security lockouts, while all other signed-in channels keep publishing normally.

### Layer 2 — Platform Server-Side Session Lifecycles (3 Tiers)

| Tier | Platforms | Typical Server TTL | Best Practice |
| --- | --- | --- | --- |
| **Tier A · Long-Lived Rolling** | **YouTube, X, LinkedIn, Bilibili, Zhihu, Weibo, Instagram, Threads, Facebook** | **Months to 6+ months** | Periodic scheduled visits automatically refresh rolling cookies as long as your egress IP stays stable and you do not sign out. |
| **Tier B · Medium-Cycle Creator Portals** | **Douyin, Xiaohongshu (Rednote), Kuaishou, TikTok Studio** | **~7–30 days** | Creator portals periodically require SMS/QR re-verification every 1–4 weeks or after major IP location changes. |
| **Tier C · Short-Lived Strict Security** | **WeChat Channels** (`channels.weixin.qq.com`) | **~1–3 days** | Tencent enforces short web session TTLs and offers no official passwordless creator video API. **Workaround**: Batch-schedule upcoming videos via PostPilot's **Native Scheduling** while signed in—once scheduled, Tencent servers publish on time even after the web tab expires. |

- **Exception — Certified WeChat Official Account Articles**: Configure Official `AppID` + `AppSecret` + fixed egress IP whitelist in **Agent Hub** for **truly permanent, QR-free official API publishing**.
- **Auto First-Comment CTA (`firstComment`)**: Add an optional first comment in Workbench, Queue Edit, CLI (`--first-comment`), or MCP (`firstComment`) so external links stay in comments instead of main copy—posted automatically right after main publication without ever failing a succeeded main post.
- **Hybrid Global Official APIs (`YouTube`, `LinkedIn`, `X`)**: Configure optional local-only OAuth tokens in **Agent Hub** or via CLI (`official-api-save` -> `~/.postpilot/official-apis.json`, never uploaded or echoed) for quiet background delivery; whenever unconfigured, rate-limited, or handling unsupported media formats, PostPilot automatically falls back to your signed-in local browser with zero retry penalty.

### Layer 3 — Habits to Maximize Session Longevity
1. **Keep a stable egress IP** (especially for Meta platforms, X, and TikTok; avoid frequent cross-country proxy hopping).
2. **Never clear cookies/site data** for your creator browser profile.
3. After signing back into any paused channel, click **Resume Paused Tasks** in **Agent Hub**—PostPilot automatically re-staggers expired slots 1 hour apart (`≥ now + 2h5m` for native-scheduled platforms) so nothing ever burst-fires.
