#!/usr/bin/env node
/**
 * Hard static gate: verify zero internal engineering jargon, sensitive domestic redline words,
 * retired domains, or upstream competitor issue links leak into PostPilot user-facing UI/locales.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(new URL("..", import.meta.url).pathname);

const TARGET_FILES = [
  "src/options/Workspace.tsx",
  "src/options/WorkspaceAgents.tsx",
  "src/options/WorkspaceSettings.tsx",
  "src/postpilot/gtm.ts",
  "src/postpilot/commercial-catalog.ts",
  "src/postpilot/workspace-messages.ts",
  "src/postpilot/image-source.ts",
  "src/contents/ai-slot.ts",
  "locales/zh_CN/messages.json",
  "locales/en/messages.json",
];

// Patterns forbidden anywhere in user-facing UI / i18n strings
const GLOBAL_FORBIDDEN = [
  { id: "retired-paibao-ai", pattern: /paibao\.ai/i },
  { id: "upstream-competitor-repo", pattern: /leaper-one\/MultiPost-Extension/i },
  { id: "domestic-redline-detrace", pattern: /去痕|CleanTrace|auto de-trace|de-trace/i },
  { id: "internal-price-book", pattern: /价格册|price book/i },
  { id: "internal-triage-ops", pattern: /分诊队列|热修队列|生产商户密钥/ },
  { id: "internal-crypto-engine-ui", pattern: /Ed25519|Biliup/ },
  { id: "internal-repo-root-placeholder", pattern: /<REPO_ROOT>/ },
  { id: "internal-token-prefix-copy", pattern: /pb_agt_\.\.\.|lic_\.\.\./ },
];

// Visible port numbers must never appear inside JSX text or i18n copy strings
// (internal fetch endpoint constants like `http://127.0.0.1:8797` are allowed).
const VISIBLE_PORT_FORBIDDEN = [
  { id: "visible-port-label", pattern: /(?<!127\.0\.0\.1):879[15679]\b/ },
  { id: "visible-localhost-placeholder", pattern: /placeholder="http:\/\/127\.0\.0\.1:879[15679]"/ },
  { id: "visible-cli-install-cmd", pattern: /CLI_BRIDGE_TOKEN=/ },
];

const AGENT_UI_NO_LOCAL_MCP_CLUTTER = [
  { id: "local-mcp-json-clutter", pattern: /\bmcpServers\b/ },
  { id: "local-claude-mcp-add", pattern: /claude mcp add/ },
  { id: "local-mcp-server-path", pattern: /\bmcpServerPath\b/ },
  { id: "local-npx-cmd-clutter", pattern: /\bPOSTPILOT_NPX_MCP_CMD\b/ },
  { id: "agent-ui-pre-block", pattern: /<pre\b/ },
  { id: "local-users-path-leak", pattern: /\/Users\// },
];

const violations = [];

for (const rel of TARGET_FILES) {
  const full = resolve(ROOT, rel);
  const content = readFileSync(full, "utf8");
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // Allow technical code comments explaining internal constraints in non-locale files
    const trimmed = line.trim();
    if (!rel.startsWith("locales/") && (trimmed.startsWith("//") || trimmed.startsWith("*"))) {
      continue;
    }
    const rules =
      rel === "src/options/WorkspaceAgents.tsx"
        ? [...GLOBAL_FORBIDDEN, ...VISIBLE_PORT_FORBIDDEN, ...AGENT_UI_NO_LOCAL_MCP_CLUTTER]
        : [...GLOBAL_FORBIDDEN, ...VISIBLE_PORT_FORBIDDEN];
    for (const rule of rules) {
      if (rule.pattern.test(line)) {
        violations.push({ file: rel, line: i + 1, rule: rule.id, snippet: trimmed.slice(0, 140) });
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`FAIL verify-zero-internal-jargon: ${violations.length} violation(s) found:`);
  for (const v of violations) {
    console.error(`  - ${v.file}:${v.line} [${v.rule}] ${v.snippet}`);
  }
  process.exit(1);
}

console.log(`PASS verify-zero-internal-jargon (${TARGET_FILES.length} files, 0 violations)`);
