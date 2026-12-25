# Installing PostPilot MCP Server

PostPilot supports two MCP modes:

- **Option A — Remote Streamable HTTP (Fastest, zero local build)**: Connects to PostPilot Cloud / Castwren (`https://cast.pulseagent.io/mcp`) with OAuth 2.1 DCR across 18 China & Global platforms, safe LinkedIn OAuth, `$0` X link-tax routing, and 24/7 Cloud Static Residential IP failover.
- **Option B — Local Stdio (Full 55 annotated tools)**: Pairs with the open-source PostPilot Chrome MV3 extension on your machine so browser sessions never leave your device.

---

## Option A: Remote Streamable HTTP (Cline / Claude / Cursor / ChatGPT / Gemini)

Add to `cline_mcp_settings.json` (or your MCP client config):

```json
{
  "mcpServers": {
    "postpilot-cloud": {
      "url": "https://cast.pulseagent.io/mcp",
      "transportType": "streamableHttp"
    }
  }
}
```

On the first tool call, complete the OAuth 2.1 browser sign-in prompt. No API key copy-paste or local daemon is required.

---

## Option B: Local Stdio MCP (Full 55 Tools + Chrome MV3 Extension)

### Prerequisites

- Node.js >= 22 and `pnpm`
- Google Chrome / Chromium (for loading the PostPilot MV3 extension)

### Step 1: Clone & Build the Agent Runtime

```bash
git clone https://github.com/muyanaicode/postpilot.git
cd postpilot
pnpm install
pnpm agent:build
```

(Optional) Build the Chrome extension if you want local browser-session publishing:

```bash
pnpm build
```

Then load `build/chrome-mv3-prod` via `chrome://extensions` (enable Developer Mode → Load unpacked).

### Step 2: Register the Local Stdio MCP Server

Add to `cline_mcp_settings.json`, Claude Desktop (`claude_desktop_config.json`), Cursor (`.cursor/mcp.json`), or Gemini CLI (`settings.json`), replacing `/absolute/path/to/postpilot` with your clone directory:

```json
{
  "mcpServers": {
    "postpilot": {
      "command": "node",
      "args": ["/absolute/path/to/postpilot/agent/dist/mcp/server.js"],
      "env": {
        "POSTPILOT_BRIDGE_PORT": "8797",
        "POSTPILOT_CLOUD_ORIGIN": "https://cast.pulseagent.io"
      }
    }
  }
}
```

> Once the `postpilot-mcp` npm package is published, you may also launch it directly with `"command": "npx", "args": ["-y", "postpilot-mcp"]`.

### Step 3: Verify

Ask your AI assistant to call `postpilot_health` or `postpilot_list_channels` — it should return the live 18-channel capability matrix and routing options.
