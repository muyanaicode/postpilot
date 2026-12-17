#!/usr/bin/env node
/**
 * PostPilot zero-friction companion CLI entrypoint (`npx --yes github:muyanaicode/postpilot init`).
 * - `init` / `install-daemon`: idempotently installs & starts the 24/7 local Agent Hub companion
 * - `daemon-status`: prints live health JSON of Bridge + A2A
 * - `daemon` / `run-daemon`: runs the foreground supervisor
 * - All other subcommands forward cleanly to `agent/dist/cli.js` (auto-compiling if needed).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DAEMON_SCRIPT = path.join(ROOT, "scripts", "agent-daemon.mjs");
const CLI_DIST = path.join(ROOT, "agent", "dist", "cli.js");

function ensureAgentDistBuilt() {
  if (fs.existsSync(CLI_DIST)) return;
  const tscBin = path.join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
  if (!fs.existsSync(tscBin)) {
    console.error("PostPilot agent runtime not built yet. Run `pnpm install && pnpm agent:build` first.");
    process.exit(1);
  }
  const built = spawnSync(tscBin, ["-p", path.join(ROOT, "agent", "tsconfig.json")], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (built.status !== 0) {
    process.exit(built.status ?? 1);
  }
}

const args = process.argv.slice(2);
const cmd = args[0] || "";

if (cmd === "init" || cmd === "install-daemon") {
  const res = spawnSync(process.execPath, [DAEMON_SCRIPT, "init"], { cwd: ROOT, stdio: "inherit" });
  process.exit(res.status ?? 0);
}

if (cmd === "daemon-status") {
  const res = spawnSync(process.execPath, [DAEMON_SCRIPT, "status"], { cwd: ROOT, stdio: "inherit" });
  process.exit(res.status ?? 0);
}

if (cmd === "daemon" || cmd === "run-daemon") {
  const res = spawnSync(process.execPath, [DAEMON_SCRIPT, "run"], { cwd: ROOT, stdio: "inherit" });
  process.exit(res.status ?? 0);
}

ensureAgentDistBuilt();
const forwarded = spawnSync(process.execPath, [CLI_DIST, ...args], { cwd: ROOT, stdio: "inherit" });
process.exit(forwarded.status ?? 0);
