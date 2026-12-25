#!/usr/bin/env node
/**
 * D-043 regression gate for:
 * (A) Fail-closed default-profile reauth guard (never mint slot-* or spawn blank Chrome on profile-default / reauth).
 * (B) Explicit non-default isolated profile launch still works cleanly.
 * (C) pruneOrphanGhostSlots() removes never-connected 0-account ghost slots while preserving real accounts.
 * (D) X, Threads, WeChat Channels, and Instagram wire silent-tab session detection with fast /login loggedOut guards,
 *     and WorkspaceAgents.tsx / server.ts route reauth consistently.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tempHome = mkdtempSync(join(tmpdir(), "postpilot-reauth-guard-"));
const prevHome = process.env.POSTPILOT_HOME;
const prevBrowserBin = process.env.POSTPILOT_PROFILE_BROWSER_BIN;

process.env.POSTPILOT_HOME = tempHome;
process.env.POSTPILOT_PROFILE_BROWSER_BIN = "/usr/bin/true";

const { ConnectedAccountsRegistry } = await import("../agent/dist/bridge/accounts-registry.js");

try {
  const seedNow = Date.now();
  writeFileSync(
    join(tempHome, "connected-accounts.json"),
    JSON.stringify(
      {
        schema: "postpilot.connected-accounts/v1",
        revision: 5,
        updatedAt: seedNow,
        profiles: {
          "profile-default": {
            profileId: "profile-default",
            profileLabel: "默认浏览器",
            isDefault: true,
            createdAt: seedNow - 100_000,
            lastSeenAt: seedNow - 1_000,
          },
          "slot-ghost-a": {
            profileId: "slot-ghost-a",
            profileLabel: "默认浏览器",
            isDefault: false,
            userDataDir: join(tempHome, "account-profiles", "slot-ghost-a"),
            createdAt: seedNow - 60_000,
            lastSeenAt: 0,
          },
          "slot-ghost-b": {
            profileId: "slot-ghost-b",
            profileLabel: "默认浏览器",
            isDefault: false,
            createdAt: seedNow - 10_000,
          },
          "slot-real-empty": {
            profileId: "slot-real-empty",
            profileLabel: "曾连接空间",
            isDefault: false,
            createdAt: seedNow - 120_000,
            lastSeenAt: seedNow - 50_000,
          },
          "slot-bound-unseen": {
            profileId: "slot-bound-unseen",
            profileLabel: "待重登独立号",
            isDefault: false,
            createdAt: seedNow - 120_000,
            lastSeenAt: 0,
          },
        },
        accounts: [
          {
            id: "x:profile-default:testuser",
            accountKey: "x",
            providerAccountId: "testuser",
            username: "Test X",
            source: "browser_profile",
            profileId: "profile-default",
            profileLabel: "默认浏览器",
            state: "needs_reauth",
            isDefaultForPlatform: true,
            lastVerifiedAt: seedNow - 50_000,
          },
          {
            id: "bilibili:profile-default:12345",
            accountKey: "bilibili",
            providerAccountId: "12345",
            username: "Test Bili",
            source: "browser_profile",
            profileId: "profile-default",
            profileLabel: "默认浏览器",
            state: "connected",
            isDefaultForPlatform: true,
            lastVerifiedAt: seedNow - 50_000,
          },
          {
            id: "instagram:slot-bound-unseen:ig2",
            accountKey: "instagram",
            providerAccountId: "ig2",
            username: "Test IG2",
            source: "browser_profile",
            profileId: "slot-bound-unseen",
            profileLabel: "待重登独立号",
            state: "needs_reauth",
            isDefaultForPlatform: false,
            lastVerifiedAt: seedNow - 50_000,
          },
        ],
      },
      null,
      2,
    ),
  );

  const registry = new ConnectedAccountsRegistry();
  const profilesDir = join(tempHome, "account-profiles");

  // (a) Default profile & reauth calls NEVER mint slot-* dirs or spawn Chrome
  const rDefaultExplicit = await registry.launchIsolatedProfileLogin({
    accountKey: "x",
    profileId: "profile-default",
    bridgePort: 8797,
    extensionDir: tempHome,
  });
  assert.equal(rDefaultExplicit.ok, true);
  assert.equal(rDefaultExplicit.mode, "current_browser_tab");
  assert.equal(rDefaultExplicit.profileId, "profile-default");
  assert.equal(rDefaultExplicit.targetUrl, "https://x.com/home");
  assert.equal(rDefaultExplicit.browserBinary, undefined, "must not spawn browser on profile-default");

  const rReauthNoId = await registry.launchIsolatedProfileLogin({
    accountKey: "instagram",
    mode: "reauth",
    bridgePort: 8797,
    extensionDir: tempHome,
  });
  assert.equal(rReauthNoId.ok, true);
  assert.equal(rReauthNoId.mode, "current_browser_tab");
  assert.equal(rReauthNoId.profileId, "profile-default");
  assert.equal(rReauthNoId.targetUrl, "https://www.instagram.com/");
  assert.equal(rReauthNoId.browserBinary, undefined, "must not spawn browser on mode=reauth without non-default profileId");

  const rLegacySynthetic = await registry.launchIsolatedProfileLogin({
    accountKey: "threads",
    profileId: "browser-2bdfd321",
    bridgePort: 8797,
    extensionDir: tempHome,
  });
  assert.equal(rLegacySynthetic.ok, true);
  assert.equal(rLegacySynthetic.mode, "current_browser_tab");
  assert.equal(rLegacySynthetic.profileId, "profile-default");
  assert.equal(existsSync(profilesDir), false, "no account-profiles directory may be created on guarded reauth");

  // (c) pruneOrphanGhostSlots() removes never-connected 0-account slots, preserves default / seen / bound accounts
  const pruned = await registry.pruneOrphanGhostSlots();
  assert.deepEqual(pruned.sort(), ["slot-ghost-a", "slot-ghost-b"]);
  const snapAfterPrune = await registry.buildSnapshot({ activeSessions: [] });
  assert.deepEqual(
    snapAfterPrune.profiles.map((p) => p.profileId).sort(),
    ["profile-default", "slot-bound-unseen", "slot-real-empty"],
  );
  assert.equal(snapAfterPrune.records.length, 3, "must preserve all connected and needs_reauth accounts");

  // (b) Explicit non-default isolated slot creation and non-default slot reauth still work
  const rIsolatedNew = await registry.launchIsolatedProfileLogin({
    accountKey: "bilibili",
    profileLabel: "矩阵测试号",
    mode: "isolated",
    bridgePort: 8797,
    extensionDir: tempHome,
  });
  assert.equal(rIsolatedNew.ok, true);
  assert.equal(rIsolatedNew.mode, "isolated_profile");
  assert.match(rIsolatedNew.profileId, /^slot-/);
  assert.equal(rIsolatedNew.browserBinary, "/usr/bin/true");
  assert.ok(rIsolatedNew.userDataDir && existsSync(rIsolatedNew.userDataDir), "isolated userDataDir must be created");

  const rIsolatedReauth = await registry.launchIsolatedProfileLogin({
    accountKey: "instagram",
    profileId: "slot-bound-unseen",
    mode: "reauth",
    bridgePort: 8797,
    extensionDir: tempHome,
  });
  assert.equal(rIsolatedReauth.ok, true);
  assert.equal(rIsolatedReauth.mode, "isolated_profile");
  assert.equal(rIsolatedReauth.profileId, "slot-bound-unseen");
  assert.equal(rIsolatedReauth.browserBinary, "/usr/bin/true");

  const mintedDirs = readdirSync(profilesDir);
  assert.deepEqual(mintedDirs.sort(), [rIsolatedNew.profileId, "slot-bound-unseen"].sort());

  // (c2) Defense-in-depth: indeterminate probes NEVER demote connected accounts; confirmed unconfirmedKeys DO
  await registry.syncProfileProbedAccounts({
    profileId: "profile-default",
    profileLabel: "默认浏览器",
    probedAccounts: {
      youtube: { provider: "youtube", accountId: "yt1", username: "Test YT" },
      x: { provider: "x", accountId: "testuser", username: "Test X" },
    },
    unconfirmedKeys: [],
    indeterminateKeys: [],
  });
  await registry.syncProfileProbedAccounts({
    profileId: "profile-default",
    profileLabel: "默认浏览器",
    probedAccounts: {},
    unconfirmedKeys: ["youtube", "x"],
    indeterminateKeys: ["youtube"],
  });
  const snapAfterTriState = await registry.buildSnapshot({
    activeSessions: [
      {
        profileId: "profile-default",
        profileLabel: "默认浏览器",
        extensionId: "test-ext",
        version: "1.1.0",
        lastContact: Date.now(),
      },
    ],
  });
  const ytAfter = snapAfterTriState.records.find((r) => r.accountKey === "youtube");
  const xAfter = snapAfterTriState.records.find((r) => r.accountKey === "x");
  assert.equal(ytAfter?.state, "connected", "indeterminate youtube must stay connected even if listed in unconfirmedKeys");
  assert.equal(xAfter?.state, "needs_reauth", "confirmed logged-out x must flip to needs_reauth");

  // (d) Probe & UI wiring assertions
  const xSrc = readFileSync(join(repoRoot, "src/sync/account/x.ts"), "utf8");
  const openTabCallIdx = xSrc.indexOf("await probeOpenTabAccountDetailed(");
  const swFetchCallIdx = xSrc.indexOf('await fetch("https://x.com/home"');
  const silentTabCallIdx = xSrc.indexOf("await probeSilentTabAccountDetailed(");
  assert.ok(openTabCallIdx > 0 && swFetchCallIdx > openTabCallIdx, "x.ts must probe open tab before SW fetch");
  assert.ok(silentTabCallIdx > swFetchCallIdx, "x.ts must fall back to silent tab after SW fetch");
  assert.match(xSrc, /probeSilentTabAccountDetailed\("https:\/\/x\.com\/home"/);
  assert.match(xSrc, /probeWhileLoading:\s*true/);
  assert.match(xSrc, /timeoutMs:\s*10_500/);
  assert.match(xSrc, /signal:\s*AbortSignal\.timeout\(3_000\)/);
  assert.match(xSrc, /\/\\\/i\\\/flow\\\/login\|\\\/login\/i\.test\(location\.href\)\)\s*return\s*\{\s*loggedOut:\s*true\s*\}/);
  assert.match(xSrc, /UserAvatar-Container-/);
  assert.match(xSrc, /document\.cookie\.match\([\s\S]*twid/);
  assert.match(xSrc, /fetch\(`\/i\/user\/\$\{twid\}`/);
  assert.match(xSrc, /!twid\s*&&\s*document\.querySelector\('a\[data-testid="loginButton"\]/);
  assert.match(xSrc, /AccountProbeIndeterminateError/);
  assert.doesNotMatch(xSrc, /AAAAA[A-Za-z0-9%+/=_-]{20,}/, "x.ts must never hardcode an X web bearer token");

  const probeHelperSrc = readFileSync(join(repoRoot, "src/sync/account/tab-probe-helper.ts"), "utf8");
  assert.match(probeHelperSrc, /probeWhileLoading\?:\s*boolean;/);
  assert.match(probeHelperSrc, /Date\.now\(\)\s*\+\s*2_500/);
  assert.match(probeHelperSrc, /const MAX_CONCURRENT_SILENT_TABS = 2;/);
  assert.match(probeHelperSrc, /export class AccountProbeIndeterminateError extends Error/);
  assert.match(probeHelperSrc, /withSilentTabSlot/);

  const accountSrc = readFileSync(join(repoRoot, "src/sync/account.ts"), "utf8");
  const timeoutMatch = accountSrc.match(/const ACCOUNT_CHECK_TIMEOUT_MS = ([\d_]+);/);
  assert.ok(timeoutMatch, "account.ts must declare ACCOUNT_CHECK_TIMEOUT_MS");
  const timeoutVal = Number(timeoutMatch[1].replaceAll("_", ""));
  assert.ok(timeoutVal >= 24_000, `ACCOUNT_CHECK_TIMEOUT_MS must be >= 24000, got ${timeoutVal}`);
  assert.match(accountSrc, /indeterminate:\s*string\[\];/);
  assert.match(accountSrc, /indeterminate\.push\(accountKey\);/);

  const threadsSrc = readFileSync(join(repoRoot, "src/sync/account/threads.ts"), "utf8");
  assert.match(threadsSrc, /probeOpenTabAccountDetailed\([\s\S]*threads\.com[\s\S]*threads\.net/);
  assert.match(threadsSrc, /probeSilentTabAccountDetailed\("https:\/\/www\.threads\.com\/"/);
  assert.match(threadsSrc, /probeWhileLoading:\s*true/);
  assert.match(threadsSrc, /timeoutMs:\s*10_500/);
  assert.match(threadsSrc, /maxAttempts:\s*10/);
  assert.match(threadsSrc, /AccountProbeIndeterminateError/);
  assert.match(threadsSrc, /\/\\\/login.*test\(location\.href\)\)\s*return\s*\{\s*loggedOut:\s*true\s*\}/);

  const wxChannelSrc = readFileSync(join(repoRoot, "src/sync/account/weixinchannel.ts"), "utf8");
  assert.match(wxChannelSrc, /probeSilentTabAccountDetailed\(\s*"https:\/\/channels\.weixin\.qq\.com\/platform"/);
  assert.match(wxChannelSrc, /AccountProbeIndeterminateError/);
  assert.match(wxChannelSrc, /\/\\\/login.*test\(location\.href\)\)\s*return\s*\{\s*loggedOut:\s*true\s*\}/);

  const igSrc = readFileSync(join(repoRoot, "src/sync/account/instagram.ts"), "utf8");
  assert.match(igSrc, /probeSilentTabAccountDetailed\("https:\/\/www\.instagram\.com\/"/);
  assert.match(igSrc, /probeWhileLoading:\s*true/);
  assert.match(igSrc, /maxAttempts:\s*10/);
  assert.match(igSrc, /timeoutMs:\s*10_500/);
  assert.match(igSrc, /AccountProbeIndeterminateError/);
  assert.match(igSrc, /loggedOut:\s*true/);

  const ytSrc = readFileSync(join(repoRoot, "src/sync/account/youtube.ts"), "utf8");
  assert.match(ytSrc, /probeSilentTabAccountDetailed\("https:\/\/studio\.youtube\.com\/"/);
  assert.match(ytSrc, /probeWhileLoading:\s*true/);
  assert.match(ytSrc, /AccountProbeIndeterminateError/);

  const liSrc = readFileSync(join(repoRoot, "src/sync/account/linkedin.ts"), "utf8");
  assert.match(liSrc, /probeSilentTabAccountDetailed\("https:\/\/www\.linkedin\.com\/feed\/"/);
  assert.match(liSrc, /probeWhileLoading:\s*true/);
  assert.match(liSrc, /AccountProbeIndeterminateError/);

  const uiSrc = readFileSync(join(repoRoot, "src/options/WorkspaceAgents.tsx"), "utf8");
  assert.match(uiSrc, /profileId === "profile-default" \|\| \(isReauth && !profileId\)/);
  assert.match(uiSrc, /已在当前 Chrome 打开登录页，确认登录后点「刷新连接状态」即可同步。/);
  assert.match(uiSrc, /mode:\s*"reauth"/);
  assert.match(uiSrc, /indeterminateKeys/);

  const serverSrc = readFileSync(join(repoRoot, "agent/bridge/server.ts"), "utf8");
  const modeMatches = serverSrc.match(/body\.mode === "reauth" \|\| body\.mode === "isolated"/g) ?? [];
  assert.equal(modeMatches.length, 2, "both open-profile HTTP routes must forward mode guard");
  assert.match(serverSrc, /indeterminateKeys/);

  console.log(
    "PASS verify-profile-reauth-guard (default-reauth guard, isolated slot launch, orphan ghost prune, 4-platform silent-tab + /login guards, UI & route wiring)",
  );
} finally {
  if (prevHome === undefined) delete process.env.POSTPILOT_HOME;
  else process.env.POSTPILOT_HOME = prevHome;
  if (prevBrowserBin === undefined) delete process.env.POSTPILOT_PROFILE_BROWSER_BIN;
  else process.env.POSTPILOT_PROFILE_BROWSER_BIN = prevBrowserBin;
  rmSync(tempHome, { recursive: true, force: true });
}
