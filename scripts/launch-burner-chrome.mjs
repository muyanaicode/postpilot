#!/usr/bin/env node
/**
 * Launch an isolated burner Chrome instance with a dedicated user-data-dir
 * (~/.postpilot/chrome-burner-profile) loading build/chrome-mv3-dev so development
 * and selector testing never touch the user's primary Chrome profile.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const POSTPILOT_HOME = process.env.POSTPILOT_HOME?.trim() || join(homedir(), ".postpilot");
const BURNER_PROFILE_DIR = join(POSTPILOT_HOME, "chrome-burner-profile");
const DEV_EXT_DIR = join(ROOT, "build", "chrome-mv3-dev");
const CHROME_BIN =
  process.env.POSTPILOT_BURNER_CHROME_BIN?.trim() ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function main() {
  const dryRun = process.argv.includes("--dry-run");
  const args = [
    `--user-data-dir=${BURNER_PROFILE_DIR}`,
    `--load-extension=${DEV_EXT_DIR}`,
    "--no-first-run",
    "--no-default-browser-check",
  ];
  if (dryRun) {
    console.log(
      JSON.stringify({
        ok: true,
        dryRun: true,
        chromeBin: CHROME_BIN,
        chromeExists: existsSync(CHROME_BIN),
        burnerProfileDir: BURNER_PROFILE_DIR,
        extensionDir: DEV_EXT_DIR,
        extensionExists: existsSync(DEV_EXT_DIR),
        args,
      }),
    );
    return;
  }

  if (!existsSync(CHROME_BIN)) {
    console.error(`Chrome binary not found at ${CHROME_BIN}. Set POSTPILOT_BURNER_CHROME_BIN to override.`);
    process.exit(1);
  }
  if (!existsSync(DEV_EXT_DIR)) {
    console.error(`Dev extension build not found at ${DEV_EXT_DIR}. Run pnpm dev first.`);
    process.exit(1);
  }
  mkdirSync(BURNER_PROFILE_DIR, { recursive: true, mode: 0o700 });
  const child = spawn(CHROME_BIN, args, { detached: true, stdio: "ignore" });
  child.unref();
  console.log(
    JSON.stringify({
      ok: true,
      pid: child.pid,
      burnerProfileDir: BURNER_PROFILE_DIR,
      extensionDir: DEV_EXT_DIR,
    }),
  );
}

main();
