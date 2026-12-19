#!/usr/bin/env node
/**
 * agent-daemon.mjs — PostPilot 24/7 Local Agent Hub Supervisor (Bridge :8797 + A2A :8796).
 *
 * Usage:
 *   node scripts/agent-daemon.mjs run              # Supervise Bridge (:8797) + A2A (:8796) in foreground
 *   node scripts/agent-daemon.mjs status           # Print live JSON health of Bridge + A2A
 *   node scripts/agent-daemon.mjs install-launchd  # Install & start macOS user LaunchAgent (com.paibao.postpilot-agent-hub)
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const HOME = os.homedir();
const BRIDGE_PORT = Number(process.env.POSTPILOT_BRIDGE_PORT || 8797);
const A2A_PORT = Number(process.env.POSTPILOT_A2A_PORT || 8796);
const LABEL = "com.paibao.postpilot-agent-hub";
const LAUNCH_AGENT_PATH = path.join(HOME, "Library", "LaunchAgents", `${LABEL}.plist`);
const LOG_DIR = path.join(HOME, ".postpilot");
const LOG_PATH = path.join(LOG_DIR, "agent-hub.log");

async function probeJson(url, timeoutMs = 2000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { online: false, status: res.status };
    const body = await res.json();
    return { online: true, status: res.status, body };
  } catch (err) {
    return { online: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function getStatus() {
  const [bridge, a2a] = await Promise.all([
    probeJson(`http://127.0.0.1:${BRIDGE_PORT}/v1/health`),
    probeJson(`http://127.0.0.1:${A2A_PORT}/.well-known/agent.json`),
  ]);
  return {
    ok: bridge.online && a2a.online,
    bridgePort: BRIDGE_PORT,
    a2aPort: A2A_PORT,
    bridgeOnline: bridge.online,
    extensionConnected: Boolean(bridge.body?.extensionConnected),
    extensionId: bridge.body?.extensionId ?? null,
    extensionVersion: bridge.body?.extensionVersion ?? null,
    connectedExtensions: bridge.body?.connectedExtensions ?? [],
    a2aOnline: a2a.online,
    a2aSkills: Array.isArray(a2a.body?.skills) ? a2a.body.skills.length : 0,
    launchAgentInstalled: fs.existsSync(LAUNCH_AGENT_PATH),
  };
}

function resolvePermanentNodeBin() {
  const candidates = [];
  const fnmDir = path.join(HOME, ".local", "share", "fnm", "node-versions");
  if (fs.existsSync(fnmDir)) {
    const versions = fs
      .readdirSync(fnmDir)
      .filter((d) => /^v(2[0-9]|[3-9][0-9])\./.test(d))
      .sort()
      .reverse();
    for (const v of versions) {
      candidates.push(path.join(fnmDir, v, "installation", "bin", "node"));
    }
  }
  candidates.push("/opt/homebrew/bin/node", "/usr/local/bin/node");
  if (process.execPath && !/fnm_multishells|cmux-cli-shims/.test(process.execPath)) {
    candidates.push(process.execPath);
  }
  for (const bin of candidates) {
    if (fs.existsSync(bin) && !/fnm_multishells|cmux-cli-shims/.test(bin)) {
      return bin;
    }
  }
  throw new Error("Could not locate a permanent non-ephemeral Node >=20 binary for launchd");
}

function superviseService({ name, scriptRel, healthUrl, envExtra = {} }) {
  const scriptPath = path.join(ROOT, scriptRel);
  let child = null;
  let stopping = false;

  const ensureRunning = async () => {
    if (stopping || child) return;
    const h = await probeJson(healthUrl, 1200);
    if (h.online) return;
    child = spawn(process.execPath, [scriptPath], {
      cwd: ROOT,
      env: { ...process.env, ...envExtra },
      stdio: "inherit",
    });
    console.log(`[postpilot-hub] started ${name} (pid=${child.pid})`);
    child.on("exit", (code, sig) => {
      console.log(`[postpilot-hub] ${name} exited code=${code} sig=${sig}`);
      child = null;
      if (!stopping) setTimeout(() => void ensureRunning(), 2500);
    });
  };

  void ensureRunning();
  const interval = setInterval(() => void ensureRunning(), 10_000);
  return {
    stop() {
      stopping = true;
      clearInterval(interval);
      if (child && !child.killed) child.kill("SIGTERM");
    },
  };
}

async function runSupervisor() {
  fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
  const bridge = superviseService({
    name: `bridge:${BRIDGE_PORT}`,
    scriptRel: path.join("agent", "dist", "bridge", "server.js"),
    healthUrl: `http://127.0.0.1:${BRIDGE_PORT}/v1/health`,
    envExtra: { POSTPILOT_BRIDGE_PORT: String(BRIDGE_PORT) },
  });
  const a2a = superviseService({
    name: `a2a:${A2A_PORT}`,
    scriptRel: path.join("agent", "dist", "a2a", "server.js"),
    healthUrl: `http://127.0.0.1:${A2A_PORT}/.well-known/agent.json`,
    envExtra: { POSTPILOT_A2A_PORT: String(A2A_PORT), POSTPILOT_BRIDGE_PORT: String(BRIDGE_PORT) },
  });
  const shutdown = () => {
    bridge.stop();
    a2a.stop();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

async function installLaunchd() {
  const nodeBin = resolvePermanentNodeBin();
  const daemonScript = path.join(ROOT, "scripts", "agent-daemon.mjs");
  const bridgeDist = path.join(ROOT, "agent", "dist", "bridge", "server.js");
  const a2aDist = path.join(ROOT, "agent", "dist", "a2a", "server.js");
  if (!fs.existsSync(bridgeDist) || !fs.existsSync(a2aDist)) {
    const tscBin = path.join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
    if (fs.existsSync(tscBin)) {
      const built = spawnSync(tscBin, ["-p", path.join(ROOT, "agent", "tsconfig.json")], {
        cwd: ROOT,
        stdio: "inherit",
      });
      if (built.status !== 0) {
        throw new Error("Failed to build agent runtime (`tsc -p agent/tsconfig.json`).");
      }
    }
  }
  if (!fs.existsSync(bridgeDist) || !fs.existsSync(a2aDist)) {
    throw new Error("Run `pnpm agent:build` first so agent/dist/{bridge,a2a}/server.js exist");
  }
  fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(LAUNCH_AGENT_PATH), { recursive: true });

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin}</string>
    <string>${daemonScript}</string>
    <string>run</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${ROOT}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>ProcessType</key>
  <string>Background</string>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${LOG_PATH}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_PATH}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${HOME}</string>
    <key>POSTPILOT_BRIDGE_PORT</key>
    <string>${BRIDGE_PORT}</string>
    <key>POSTPILOT_A2A_PORT</key>
    <string>${A2A_PORT}</string>
  </dict>
</dict>
</plist>
`;
  fs.writeFileSync(LAUNCH_AGENT_PATH, plist, "utf8");
  const uid = process.getuid();
  spawnSync("launchctl", ["bootout", `gui/${uid}/${LABEL}`], { stdio: "ignore" });
  let killedAny = false;
  for (const port of [BRIDGE_PORT, A2A_PORT]) {
    const lsof = spawnSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" });
    for (const rawPid of String(lsof.stdout || "").split(/\s+/).filter(Boolean)) {
      const ps = spawnSync("ps", ["-p", rawPid, "-o", "command="], { encoding: "utf8" });
      const cmdLine = String(ps.stdout || "");
      if (
        cmdLine.includes("agent/dist/bridge/server.js") ||
        cmdLine.includes("agent/dist/a2a/server.js") ||
        cmdLine.includes("scripts/agent-daemon.mjs")
      ) {
        try {
          process.kill(Number(rawPid), "SIGTERM");
          killedAny = true;
        } catch {
          // ignore
        }
      }
    }
  }
  if (killedAny) {
    await new Promise((r) => setTimeout(r, 400));
  }
  spawnSync("launchctl", ["enable", `gui/${uid}/${LABEL}`], { stdio: "ignore" });
  const boot = spawnSync("launchctl", ["bootstrap", `gui/${uid}`, LAUNCH_AGENT_PATH], { encoding: "utf8" });
  if (boot.status !== 0) {
    throw new Error(`launchctl bootstrap failed: ${boot.stderr || boot.stdout}`);
  }
  spawnSync("launchctl", ["kickstart", "-kp", `gui/${uid}/${LABEL}`], { stdio: "ignore" });
  for (let i = 0; i < 20; i += 1) {
    const st = await getStatus();
    if (st.bridgeOnline && st.a2aOnline) {
      console.log(JSON.stringify({ installed: true, nodeBin, plist: LAUNCH_AGENT_PATH, status: st }, null, 2));
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const finalSt = await getStatus();
  console.error(JSON.stringify({ installed: true, warning: "services still booting", status: finalSt }, null, 2));
  process.exit(1);
}

async function startDetachedSupervisor() {
  const daemonScript = path.join(ROOT, "scripts", "agent-daemon.mjs");
  const bridgeDist = path.join(ROOT, "agent", "dist", "bridge", "server.js");
  const a2aDist = path.join(ROOT, "agent", "dist", "a2a", "server.js");
  if (!fs.existsSync(bridgeDist) || !fs.existsSync(a2aDist)) {
    const tscBin = path.join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
    if (fs.existsSync(tscBin)) {
      spawnSync(tscBin, ["-p", path.join(ROOT, "agent", "tsconfig.json")], { cwd: ROOT, stdio: "inherit" });
    }
  }
  if (!fs.existsSync(bridgeDist) || !fs.existsSync(a2aDist)) {
    throw new Error("Run `pnpm agent:build` first so agent/dist/{bridge,a2a}/server.js exist");
  }
  fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
  const outFd = fs.openSync(LOG_PATH, "a");
  const child = spawn(process.execPath, [daemonScript, "run"], {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", outFd, outFd],
    env: { ...process.env, POSTPILOT_BRIDGE_PORT: String(BRIDGE_PORT), POSTPILOT_A2A_PORT: String(A2A_PORT) },
  });
  child.unref();
  fs.writeFileSync(path.join(LOG_DIR, "agent-hub.pid"), `${child.pid}\n`, { mode: 0o600 });
  for (let i = 0; i < 20; i += 1) {
    const st = await getStatus();
    if (st.bridgeOnline && st.a2aOnline) {
      console.log(JSON.stringify({ ok: true, started: true, mode: "detached", pid: child.pid, log: LOG_PATH, status: st }, null, 2));
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const finalSt = await getStatus();
  console.error(JSON.stringify({ ok: false, started: true, warning: "services still booting", status: finalSt }, null, 2));
  process.exit(1);
}

async function initCompanion() {
  const existing = await getStatus();
  if (existing.ok) {
    console.log(JSON.stringify({ ok: true, alreadyRunning: true, status: existing }, null, 2));
    return;
  }
  if (process.platform === "darwin") {
    await installLaunchd();
    return;
  }
  await startDetachedSupervisor();
}

const cmd = process.argv[2] || "status";
if (cmd === "run") {
  await runSupervisor();
} else if (cmd === "status") {
  const st = await getStatus();
  console.log(JSON.stringify(st, null, 2));
  if (!st.ok) process.exit(1);
} else if (cmd === "init") {
  await initCompanion();
} else if (cmd === "install-launchd") {
  await installLaunchd();
} else {
  console.error("Usage: node scripts/agent-daemon.mjs [init|run|status|install-launchd]");
  process.exit(2);
}
