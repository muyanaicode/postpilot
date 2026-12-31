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

  // (d) Probe & UI wiring assertions — ALL 11 strict platforms must be passive open-tab only (zero silent tabs / private APIs)
  const xSrc = readFileSync(join(repoRoot, "src/sync/account/x.ts"), "utf8");
  assert.doesNotMatch(xSrc, /probeSilentTabAccountDetailed/, "x.ts must never open hidden background tabs");
  assert.doesNotMatch(xSrc, /fetch\("https:\/\/x\.com\/home"/, "x.ts must never bare-fetch /home from SW");
  assert.doesNotMatch(xSrc, /fetch\(`\/i\/user\//, "x.ts must never hit /i/user redirect endpoint");
  assert.match(xSrc, /probeOpenTabAccountDetailed\(/);
  assert.match(xSrc, /getPlatformRiskCooldown\("x"\)/);
  assert.match(xSrc, /manualResetOnly:\s*true/);
  assert.match(xSrc, /detectRiskSignal/);
  assert.match(xSrc, /UserAvatar-Container-/);
  assert.match(xSrc, /document\.cookie\.match\([\s\S]*twid/);
  assert.match(xSrc, /!twid\s*&&\s*document\.querySelector\('a\[data-testid="loginButton"\]/);
  assert.match(xSrc, /AccountProbeIndeterminateError/);
  assert.doesNotMatch(xSrc, /AAAAA[A-Za-z0-9%+/=_-]{20,}/, "x.ts must never hardcode an X web bearer token");

  const probePolicySrc = readFileSync(join(repoRoot, "src/sync/account/probe-policy.ts"), "utf8");
  for (const plat of [
    "facebook",
    "instagram",
    "threads",
    "linkedin",
    "x",
    "youtube",
    "tiktok",
    "rednote",
    "weixinchannel",
    "kuaishou",
    "weibo",
  ]) {
    assert.match(probePolicySrc, new RegExp(`"${plat}"`), `probe-policy.ts must include ${plat}`);
  }
  assert.match(probePolicySrc, /RISK_COOLDOWN_MS = 24 \* 60 \* 60_000/);
  assert.match(probePolicySrc, /manualResetOnly\?:\s*boolean/);
  assert.match(probePolicySrc, /postpilot\.probe\.risk_cooldowns\.v1/);

  const probeHelperSrc = readFileSync(join(repoRoot, "src/sync/account/tab-probe-helper.ts"), "utf8");
  assert.match(probeHelperSrc, /probeWhileLoading\?:\s*boolean;/);
  assert.match(probeHelperSrc, /Date\.now\(\)\s*\+\s*2_500/);
  assert.match(probeHelperSrc, /const MAX_CONCURRENT_SILENT_TABS = 2;/);
  assert.match(probeHelperSrc, /export class AccountProbeIndeterminateError extends Error/);
  assert.match(probeHelperSrc, /withSilentTabSlot/);
  assert.match(probeHelperSrc, /isStrictAntiAutomationUrl\(targetUrl\)/);
  assert.match(probeHelperSrc, /strict_anti_automation_silent_tab_blocked/);
  assert.match(probeHelperSrc, /status:\s*"risk_blocked"/);
  assert.match(probeHelperSrc, /detectRiskSignal\(candidate\.url/);

  const accountSrc = readFileSync(join(repoRoot, "src/sync/account.ts"), "utf8");
  const timeoutMatch = accountSrc.match(/const ACCOUNT_CHECK_TIMEOUT_MS = ([\d_]+);/);
  assert.ok(timeoutMatch, "account.ts must declare ACCOUNT_CHECK_TIMEOUT_MS");
  const timeoutVal = Number(timeoutMatch[1].replaceAll("_", ""));
  assert.ok(timeoutVal >= 24_000, `ACCOUNT_CHECK_TIMEOUT_MS must be >= 24000, got ${timeoutVal}`);
  assert.match(accountSrc, /indeterminate:\s*string\[\];/);
  assert.match(accountSrc, /indeterminate\.push\(accountKey\);/);
  assert.match(accountSrc, /MAX_CONCURRENT_PROBES = 3/);
  assert.match(accountSrc, /getPlatformRiskCooldown\(accountKey\)/);

  // Strict Anti-Ban Passive-Only Guards across all 11 platforms
  const threadsSrc = readFileSync(join(repoRoot, "src/sync/account/threads.ts"), "utf8");
  assert.match(threadsSrc, /probeOpenTabAccountDetailed\([\s\S]*threads\.com[\s\S]*threads\.net/);
  assert.doesNotMatch(threadsSrc, /probeSilentTabAccountDetailed/, "threads.ts must never open hidden background tabs");
  assert.doesNotMatch(threadsSrc, /fetch\("https:\/\/www\.threads\.com\/"/, "threads.ts must never bare-fetch from SW");
  assert.match(threadsSrc, /getPlatformRiskCooldown\("threads"\)/);
  assert.match(threadsSrc, /threads_checkpoint_or_suspended/);
  assert.match(threadsSrc, /AccountProbeIndeterminateError/);

  const fbSrc = readFileSync(join(repoRoot, "src/sync/account/facebook.ts"), "utf8");
  assert.doesNotMatch(fbSrc, /fetch\("https:\/\/www\.facebook\.com\/me"/, "facebook.ts must never bare-fetch /me from SW");
  assert.doesNotMatch(fbSrc, /probeSilentTabAccountDetailed/, "facebook.ts must never open hidden background tabs");
  assert.match(fbSrc, /getPlatformRiskCooldown\("facebook"\)/);
  assert.match(fbSrc, /checkpoint/);
  assert.match(fbSrc, /disabled/);
  assert.match(fbSrc, /facebook_checkpoint_or_suspended/);

  const wxChannelSrc = readFileSync(join(repoRoot, "src/sync/account/weixinchannel.ts"), "utf8");
  assert.doesNotMatch(wxChannelSrc, /probeSilentTabAccountDetailed/, "weixinchannel.ts must never open hidden background tabs");
  assert.doesNotMatch(wxChannelSrc, /mmfinderassistant-bin\/auth\/auth_data/, "weixinchannel.ts must never hit private auth_data API");
  assert.match(wxChannelSrc, /probeOpenTabAccountDetailed\(/);
  assert.match(wxChannelSrc, /getPlatformRiskCooldown\("weixinchannel"\)/);
  assert.match(wxChannelSrc, /manualResetOnly:\s*true/);
  assert.match(wxChannelSrc, /AccountProbeIndeterminateError/);

  const igSrc = readFileSync(join(repoRoot, "src/sync/account/instagram.ts"), "utf8");
  assert.doesNotMatch(igSrc, /web_form_data/, "instagram.ts must never call private /accounts/edit/web_form_data/");
  assert.doesNotMatch(igSrc, /accounts\/edit/, "instagram.ts must never fetch /accounts/edit/");
  assert.doesNotMatch(igSrc, /probeSilentTabAccountDetailed/, "instagram.ts must never open hidden background tabs");
  assert.match(igSrc, /getPlatformRiskCooldown\("instagram"\)/);
  assert.match(igSrc, /instagram_checkpoint_or_suspended/);
  assert.match(igSrc, /AccountProbeIndeterminateError/);

  const ytSrc = readFileSync(join(repoRoot, "src/sync/account/youtube.ts"), "utf8");
  assert.doesNotMatch(ytSrc, /probeSilentTabAccountDetailed/, "youtube.ts must never open hidden background tabs");
  assert.doesNotMatch(ytSrc, /fetch\("https:\/\/studio\.youtube\.com\/"/, "youtube.ts must never bare-fetch Studio from SW");
  assert.match(ytSrc, /probeOpenTabAccountDetailed\(/);
  assert.match(ytSrc, /getPlatformRiskCooldown\("youtube"\)/);
  assert.match(ytSrc, /manualResetOnly:\s*true/);
  assert.match(ytSrc, /AccountProbeIndeterminateError/);

  const rednoteSrc = readFileSync(join(repoRoot, "src/sync/account/rednote.ts"), "utf8");
  assert.doesNotMatch(rednoteSrc, /probeSilentTabAccountDetailed/, "rednote.ts must never open hidden background tabs");
  assert.doesNotMatch(rednoteSrc, /api\/galaxy\/user\/info/, "rednote.ts must never bare-fetch galaxy user info API");
  assert.match(rednoteSrc, /probeOpenTabAccountDetailed\(/);
  assert.match(rednoteSrc, /getPlatformRiskCooldown\("rednote"\)/);
  assert.match(rednoteSrc, /manualResetOnly:\s*true/);

  const kuaishouSrc = readFileSync(join(repoRoot, "src/sync/account/kuaishou.ts"), "utf8");
  assert.doesNotMatch(kuaishouSrc, /probeSilentTabAccountDetailed/, "kuaishou.ts must never open hidden background tabs");
  assert.doesNotMatch(kuaishouSrc, /fetch\("https:\/\/cp\.kuaishou\.com\/profile"/, "kuaishou.ts must never bare-fetch profile from SW");
  assert.match(kuaishouSrc, /probeOpenTabAccountDetailed\(/);
  assert.match(kuaishouSrc, /getPlatformRiskCooldown\("kuaishou"\)/);
  assert.match(kuaishouSrc, /manualResetOnly:\s*true/);

  const weiboSrc = readFileSync(join(repoRoot, "src/sync/account/weibo.ts"), "utf8");
  assert.doesNotMatch(weiboSrc, /probeSilentTabAccountDetailed/, "weibo.ts must never open hidden background tabs");
  assert.doesNotMatch(weiboSrc, /m\.weibo\.cn\/api\/config/, "weibo.ts must never bare-fetch m.weibo.cn config API");
  assert.doesNotMatch(weiboSrc, /ajax\/profile\/info/, "weibo.ts must never call private ajax/profile/info API");
  assert.match(weiboSrc, /probeOpenTabAccountDetailed\(/);
  assert.match(weiboSrc, /getPlatformRiskCooldown\("weibo"\)/);
  assert.match(weiboSrc, /manualResetOnly:\s*true/);

  const tiktokSrc = readFileSync(join(repoRoot, "src/sync/account/tiktok.ts"), "utf8");
  assert.doesNotMatch(tiktokSrc, /node-webapp\/api\/common-app-context/, "tiktok.ts must never call private common-app-context API");
  assert.doesNotMatch(tiktokSrc, /probeSilentTabAccountDetailed/, "tiktok.ts must never open hidden background tabs");
  assert.match(tiktokSrc, /probeOpenTabAccountDetailed\(/);
  assert.match(tiktokSrc, /AbortSignal\.timeout/);
  assert.match(tiktokSrc, /detectRiskSignal/);
  assert.match(tiktokSrc, /getPlatformRiskCooldown\("tiktok"\)/);
  assert.match(tiktokSrc, /manualResetOnly:\s*true/);

  const liSrc = readFileSync(join(repoRoot, "src/sync/account/linkedin.ts"), "utf8");
  assert.doesNotMatch(liSrc, /voyager\/api\/me/, "linkedin.ts must never inject /voyager/api/me fetch");
  assert.doesNotMatch(liSrc, /probeSilentTabAccountDetailed/, "linkedin.ts must never open hidden background tabs");
  assert.doesNotMatch(liSrc, /fetch\("https:\/\/www\.linkedin\.com\/feed\/"/, "linkedin.ts must never bare-fetch /feed/");
  assert.match(liSrc, /getPlatformRiskCooldown\("linkedin"\)/);
  assert.match(liSrc, /linkedin_checkpoint_or_authwall/);
  assert.match(liSrc, /AccountProbeIndeterminateError/);

  // Keep-alive & session alarm storm regression guards
  const sessionsSrc = readFileSync(join(repoRoot, "src/postpilot/sessions.ts"), "utf8");
  assert.match(sessionsSrc, /await chrome\.alarms\.get\(ALARM\)/);
  assert.doesNotMatch(sessionsSrc, /delayInMinutes:\s*1\b/, "sessions.ts must never overwrite alarm with delayInMinutes: 1");
  assert.match(sessionsSrc, /delayInMinutes:\s*PERIOD_MIN/);

  const bgIndexSrc = readFileSync(join(repoRoot, "src/background/index.ts"), "utf8");
  assert.doesNotMatch(bgIndexSrc, /QuantumEntanglementKeepAlive/, "background/index.ts must not launch QuantumEntanglementKeepAlive");
  assert.match(bgIndexSrc, /PLASMO_PUBLIC_BUILD_CHANNEL/);
  assert.match(bgIndexSrc, /postpilot\.profile\.tier/);
  assert.match(bgIndexSrc, /isDomPublishBlocked/);
  assert.match(bgIndexSrc, /DOM_BLOCKED_PUBLISH_PLATFORMS/);

  const keepAliveSrc = readFileSync(join(repoRoot, "src/utils/keep-alive.ts"), "utf8");
  assert.doesNotMatch(keepAliveSrc, /setInterval\(/, "keep-alive.ts must be a no-op with no setInterval");

  const bridgeSrc = readFileSync(join(repoRoot, "src/background/services/local-bridge.ts"), "utf8");
  assert.match(bridgeSrc, /POSTPILOT_LAST_CORE_PROBE_KEY/);
  assert.match(bridgeSrc, /HELLO_HEARTBEAT_INTERVAL_MS = 10 \* 60_000/);
  assert.match(bridgeSrc, /isStrictAntiAutomationPlatform/);
  assert.match(bridgeSrc, /getExtensionInstanceId/);
  const reconnectBlock = bridgeSrc.match(/if \(!wasPaired\) \{[\s\S]{0,280}\}/)?.[0] || "";
  assert.ok(reconnectBlock.length > 0, "local-bridge.ts must keep cache-only reconnect sync block");
  assert.doesNotMatch(reconnectBlock, /probeCore:\s*true/, "local-bridge.ts must never auto-trigger probeCore on SW reconnect");
  assert.match(bridgeSrc, /command\.payload\?\.forceProbe === true/);

  // Hybrid router, Cloud pull-worker, Bridge DOM gates & official-apis guards
  const hybridSrc = readFileSync(join(repoRoot, "agent/engines/hybrid-router.ts"), "utf8");
  assert.match(hybridSrc, /export function assertPlatformAllowed\(/);
  assert.match(hybridSrc, /POSTPILOT_ALLOW_AUTO_OFFLINE_CLOUD_FAILOVER === "1"/);

  const cloudPullSrc = readFileSync(join(repoRoot, "agent/bridge/cloud-pull-client.ts"), "utf8");
  for (const ch of ["linkedin", "facebook", "instagram", "threads"]) {
    assert.match(cloudPullSrc, new RegExp(`EXCLUDED_RUNNER_CHANNELS[\\s\\S]*"${ch}"`), `cloud-pull-client.ts must exclude ${ch}`);
  }

  const officialApiSrc = readFileSync(join(repoRoot, "agent/engines/official-apis.ts"), "utf8");
  const rateLimitBlock = officialApiSrc.match(/category:\s*"rate_limit",[\s\S]{0,160}/)?.[0] || "";
  assert.match(rateLimitBlock, /fallbackToBrowser:\s*false/, "official-apis.ts rate_limit must set fallbackToBrowser: false");
  const policyBlocks = [...officialApiSrc.matchAll(/category:\s*"platform_policy",[\s\S]{0,160}/g)].map((m) => m[0]);
  assert.ok(policyBlocks.length >= 2, "official-apis.ts must contain platform_policy error branches");
  for (const block of policyBlocks) {
    assert.match(block, /fallbackToBrowser:\s*false/, "official-apis.ts platform_policy must set fallbackToBrowser: false");
  }
  assert.match(officialApiSrc, /fb_exchange_token/);

  const uiSrc = readFileSync(join(repoRoot, "src/options/WorkspaceAgents.tsx"), "utf8");
  assert.match(uiSrc, /profileId === "profile-default" \|\| \(isReauth && !profileId\)/);
  assert.match(uiSrc, /已在当前 Chrome 打开登录页，确认登录后点「刷新连接状态」即可同步。/);
  assert.match(uiSrc, /mode:\s*"reauth"/);
  assert.match(uiSrc, /indeterminateKeys/);

  const serverSrc = readFileSync(join(repoRoot, "agent/bridge/server.ts"), "utf8");
  const modeMatches = serverSrc.match(/body\.mode === "reauth" \|\| body\.mode === "isolated"/g) ?? [];
  assert.equal(modeMatches.length, 2, "both open-profile HTTP routes must forward mode guard");
  assert.match(serverSrc, /indeterminateKeys/);
  const assertCalls = serverSrc.match(/assertPlatformAllowed\(/g) ?? [];
  assert.ok(assertCalls.length >= 5, `server.ts must route publish/profile/comment/scheduler/cloud through assertPlatformAllowed, got ${assertCalls.length}`);
  assert.match(serverSrc, /INSTANCE_CONFLICT/);
  assert.match(serverSrc, /PublishDriftBreaker/);
  assert.match(serverSrc, /platform-lease\.lock/);
  assert.match(serverSrc, /POSTPILOT_DISABLE_OFFICIAL_API_HEALTH_TIMER/);

  const ytAccountSrc = readFileSync(join(repoRoot, "src/sync/account/youtube.ts"), "utf8");
  assert.match(ytAccountSrc, /location\.hostname !== "studio\.youtube\.com"/);
  assert.doesNotMatch(ytAccountSrc, /#channel-name/);
  assert.doesNotMatch(ytAccountSrc, /channel-title/);

  console.log(
    "PASS verify-profile-reauth-guard (default-reauth guard, isolated slot launch, orphan ghost prune, 11-platform passive-only anti-ban, YouTube studio-only identity guard, session/keep-alive fixes, 4-gate DOM lock, INSTANCE_CONFLICT, drift breaker & 429/403 guards)",
  );
} finally {
  if (prevHome === undefined) delete process.env.POSTPILOT_HOME;
  else process.env.POSTPILOT_HOME = prevHome;
  if (prevBrowserBin === undefined) delete process.env.POSTPILOT_PROFILE_BROWSER_BIN;
  else process.env.POSTPILOT_PROFILE_BROWSER_BIN = prevBrowserBin;
  rmSync(tempHome, { recursive: true, force: true });
}
