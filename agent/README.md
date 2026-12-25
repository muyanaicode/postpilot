# PostPilot Agent

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-muyanaicode-postpilot-af719316/badge.svg)](https://www.tensorblock.co/mcp/servers/github-muyanaicode-postpilot-af719316)

将 PostPilot 的发布能力通过本机 bridge 暴露给 MCP、A2A 与 CLI；不依赖云服务，不把浏览器 cookie 交给外部。

## 架构

```
agent/
├── bridge/
│   ├── server.ts   # 127.0.0.1:8797 HTTP API + 扩展长轮询
│   └── client.ts   # MCP/A2A/CLI 共用的本机客户端
├── core/           # 画像、规则适配、lint、发布任务类型
├── mcp/server.ts   # MCP Server (stdio)
├── a2a/server.ts   # A2A Server (HTTP 127.0.0.1:8796)
├── cli.ts          # 命令行入口
└── skills/         # Skill 定义（草稿能力仍未接通）
```

扩展 Service Worker 主动轮询本机 bridge；bridge 绑定 `127.0.0.1`，不接受公网连接。API 客户端用 Bearer Token，Token 在 `~/.postpilot/local-api.json`（0600）；扩展使用独立 pairing key，存在 `chrome.storage.local`。

## 已接通

- `platforms`：扩展真实平台目录（112 个入口）。
- `accounts`：扩展缓存的账号身份（已去除 provider extraData）。
- `capabilities`：自动发布/填充验收矩阵（自动已验收、填充已验证、需登录）。
- `publish`：创建投递任务并返回 `taskId`；任务写入扩展的发布台账。
- `status`：按 `taskId` 读取目标状态、是否需要人工核对、错误信息；不返回内部 commit token。
- `drafts`：列表/读取/新建/更新/版本恢复/删除；保存带乐观版本检查。
- `adapt` / `lint`：本地规则适配与体检。
- 自动发布按入口验收：`VIDEO_X` / `DYNAMIC_X` 自动验收；B 站/抖音/YouTube/小红书/视频号仅填充验收；LinkedIn/知乎/微博/公众号需登录。其余入口强制只填充。

## 未接通

- AI 适配（本地 AI 配置仍由扩展 UI 使用）。
- 自动发布真实验收除 X 外的平台；填充验收不等于自动发布验收。
- 加密备份只在扩展设置页（本地文件，不经过 bridge）。

## 运行

```bash
pnpm agent:build

# 单独启动本机 bridge（可选；MCP/A2A 会自动启动）
node agent/dist/bridge/server.js

# MCP (stdio)
node agent/dist/mcp/server.js

# A2A (HTTP)
node agent/dist/a2a/server.js

# CLI
node agent/dist/cli.js platforms
node agent/dist/cli.js accounts
node agent/dist/cli.js matrix
node agent/dist/cli.js drafts
node agent/dist/cli.js draft --input '{"id":"..."}'
node agent/dist/cli.js draft-save --input draft.json
node agent/dist/cli.js draft-restore --input '{"draftId":"...","version":1}'
node agent/dist/cli.js publish --input publish.json
node agent/dist/cli.js status --input status.json
node agent/dist/cli.js adapt --input content.json
```

`publish` 输入示例：

```json
{
  "platforms": ["DYNAMIC_X"],
  "title": "标题",
  "content": "正文",
  "autoPublish": false,
  "data": { "title": "标题", "content": "正文", "tags": [], "images": [], "videos": [] }
}
```

`data` 可选；完整的 `SyncData.data`（媒体、封面、扩展字段）可以直接传入。`autoPublish` 只对已验收入口生效。

## 24/7 自主错峰排期与登录态守卫

```bash
# 安装 24/7 macOS 常驻守护进程（Bridge :8797 + A2A :8796）
pnpm agent:daemon install-launchd
pnpm agent:daemon status

# 自主排期队列（跨批次 1 小时错峰，支持失败媒体保留与 sourceMedia 自动重暂存）
node agent/dist/cli.js queue
node agent/dist/cli.js queue-enqueue --input batch.json
node agent/dist/cli.js queue-resume --input '{"platform":"VIDEO_WEIXINCHANNEL","intervalMinutes":60}'
node agent/dist/cli.js queue-tick

# 已认证微信公众号官方 API（永久免扫码）
node agent/dist/cli.js wechat-mp-config
node agent/dist/cli.js wechat-mp-publish --input article.json

# 构建后热重载本地扩展
node agent/dist/cli.js extension-reload
```

- **登录态持久机制**：本机复用真实持久浏览器 Profile（绝不清理 Cookie、不开无痕），遇到未登录/扫码弹窗第 1 次立即暂停该平台（不烧重试）；平台服务端有效期分为长效自动续期（YouTube/X/LinkedIn/B站/知乎/微博/Meta，数月～半年+）、中周期（抖音/小红书/快手/TikTok，7～30 天）与微信视频号短周期（1～3 天，建议趁扫码在线批量排入原生定时槽位）。详见 [完整使用手册](../docs/USER-GUIDE.md)。

## 安全边界

- bridge 只监听 `127.0.0.1`；API 必须带 Bearer Token；扩展 pairing key 不写入仓库。
- 对外状态不返回 commit token。
- 外部 trusted-origin 调用仍只能填充，不能自动发布；自动发布必须来自已认领的 publication task。
- 本地 API Token 文件不要提交、不要贴到对话或日志。
