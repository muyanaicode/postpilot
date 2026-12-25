# PostPilot 中文说明

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-muyanaicode-postpilot-af719316/badge.svg)](https://www.tensorblock.co/mcp/servers/github-muyanaicode-postpilot-af719316)

> **面向智能体的多平台发布浏览器扩展与 24/7 自主错峰排期引擎**
> 基于 [MultiPost-Extension](https://github.com/leaper-one/MultiPost-Extension)（Apache-2.0 许可）

[English](../README.md) | [完整使用手册](USER-GUIDE.md) | [日本語](README-jp.md) | [Français](README-fr.md) | [한국어](README-kr.md)

---

## 核心特性（v1.1.0）

- **100+ 国内外渠道覆盖与可视化发布日历**：支持抖音、小红书、B 站、微信视频号、快手、知乎、微博、微信公众号、YouTube、X、LinkedIn、TikTok、Threads、Instagram、Facebook、Pinterest、百家号、CSDN 等动态、图文、视频与播客入口；内置月视图 / 2 小时槽周视图拖拽安全改期与天文二十四节气节点。
- **Agent-First 四协议全对齐**：同时支持云端远程 HTTP MCP（30 秒 2 按钮免密接入）、本机 MCP（`52` 个带安全注解工具，`stdio`）、CLI（支持 `--format json|yaml`）与 A2A（`24` 个同步技能），本地运行时永久免费。
- **两层本地素材与媒体库 + 品牌人设与 90 天风格记忆**：内置 SHA-256 去重 / APFS 零额外占用媒体库（自动 2 秒抽帧封面）与可复用素材包（最少使用优先智能选包、达上限自动归档）；按品牌分组管理人设模板与可编辑 90 天风格记忆，自动注入 AI 改写、钩子生成、多语翻译与多平台最严交集限制计算。
- **9 大官方 API 直连 + 真实浏览器双轨混合引擎**：可选在本机 `0600` 配置 **YouTube、LinkedIn、X、TikTok、Instagram、Threads、Pinterest、Facebook** 共 8 大海外官方 API 与 **已认证微信公众号官方 API**（共 9 家，不上传云端、不回显），支持 10 分钟预刷新健康巡检与动态分区/画板发现，未配置或触发配额/媒体限制时零惩罚自动回退本机已登录浏览器。
- **封面抽帧 / 裁切 / Logo 与二维码水印工作台 + 24/7 自主错峰排期引擎**：
  - 跨批次自动 1 小时错峰（`autoStagger: true`），原生定时首槽 `≥ now + 2h5m`，严格 At-Most-Once 断点防重发与掉线重登一键恢复；
  - 平台配额自动守卫（B 站 7 槽滚动等待、快手 24h 限额滚动、知乎/微博/LinkedIn/X 到点直发）与发布后自动首评引流（`firstComment` / 多段延迟评论链）；
  - 静默后台工作窗（不抢焦点）+ 分块零拷贝流式传大视频 + 本地 `MM:SS` 视频抽帧滑块、无损裁切与 Logo/QR 水印合成。

## 登录态持久机制与各平台有效期

- **本机侧（100% 持久保存）**：复用你当前浏览器的真实持久用户配置，不开无痕、不清 Cookie；重启扩展/守护进程/电脑均保留会话；遇到掉线第 1 次即自动切入「需扫码暂停」，不盲试触发风控。
- **平台服务端三档有效期**：
  1. **数月～半年以上自动续期**：YouTube、X、LinkedIn、B 站、知乎、微博、Instagram、Threads、Facebook（出口 IP 稳定时自动续期）。
  2. **约 7～30 天复验**：抖音、小红书、快手、TikTok Studio。
  3. **约 1～3 天（微信服务端硬限制）**：微信视频号助手无法永久免扫；**最佳实践**是趁扫码在线时用 PostPilot **原生定时**一次性排好未来槽位，排入后台后即使网页掉线也会准点自动发出。**已认证微信公众号文章**配置官方 `AppID/AppSecret` + 固定出口 IP 白名单后可真正**永久免扫码**直发。

详细安装、防掉线习惯与排障见 **[完整使用手册](USER-GUIDE.md)**。

## 安装与构建

```bash
pnpm install --frozen-lockfile
pnpm agent:build      # 构建本地 Agent 与 24/7 调度器
pnpm build            # 产物：build/chrome-mv3-prod
```

在 Chrome / Edge 打开 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `build/chrome-mv3-prod`。

## 云端与商业生态（开源互相导流）

PostPilot 是 PulseAgent / 派宝产品家族的开源本地运行时，开源项目与双语言双域商业平台互相导流：

- **中文（大陆）**：[paibaowork.com](https://paibaowork.com) · [云端工作台](https://console.paibaowork.com) · [帮助中心](https://console.paibaowork.com/help) · [方案与购买](https://console.paibaowork.com/buy?product=postpilot)
- **English (global)**：[pulseagent.io](https://pulseagent.io) · [Cloud Workspace](https://console.pulseagent.io) · [Help](https://console.pulseagent.io/help) · [Plans](https://console.pulseagent.io/buy?product=postpilot&lang=en)

本地运行时永久免费（Apache-2.0），本地发布不依赖云端；云端工作台/额度/计费为可选增强。

## 上游与许可

- 上游项目：[leaper-one/MultiPost-Extension](https://github.com/leaper-one/MultiPost-Extension)（Apache-2.0），保留上游版权与署名，详见 [LICENSE](../LICENSE)。
