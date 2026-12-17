// slot-profile — 远端槽位配置拉取 + 缓存（后台侧）。
// 适配=数据：后端 /v1/slot-profiles 版本化下发；失败回退缓存/内置默认。
// 平台改版 → 后端热更 profile，扩展下次拉取即生效（无需发新版）。
import { Storage } from "@plasmohq/storage";
import { DEFAULT_PROFILES, type ProfileBundle, pickProfile } from "./slot-profiles.data";

export const SLOT_PROFILES_KEY = "postpilot.slotProfiles";
export const SLOT_PROFILES_TTL_MS = 5 * 60 * 1000;

const storage = new Storage({ area: "local" });

export interface BundleResult {
  bundle: ProfileBundle;
  source: "remote" | "cache" | "bundled";
}

export async function getSlotProfileBundle(
  config: { url?: string } | null | undefined,
  opts: { force?: boolean } = {},
): Promise<BundleResult> {
  let cache: { bundle: ProfileBundle; fetchedAt: number } | undefined;
  try {
    cache = await storage.get(SLOT_PROFILES_KEY);
  } catch {
    cache = undefined;
  }
  if (!opts.force && cache?.bundle && Date.now() - cache.fetchedAt < SLOT_PROFILES_TTL_MS) {
    return { bundle: cache.bundle, source: "cache" };
  }
  const base = (config?.url || "").replace(/\/$/, "");
  if (base) {
    try {
      const res = await fetch(`${base}/v1/slot-profiles`, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const bundle = (await res.json()) as ProfileBundle;
        if (bundle && Array.isArray(bundle.profiles) && bundle.profiles.length) {
          await storage.set(SLOT_PROFILES_KEY, { bundle, fetchedAt: Date.now() });
          return { bundle, source: "remote" };
        }
      }
    } catch {
      // 远端不可达 → 用缓存/内置
    }
  }
  return { bundle: cache?.bundle ?? DEFAULT_PROFILES, source: cache?.bundle ? "cache" : "bundled" };
}

export { pickProfile };
export type { ProfileBundle, PlatformProfile, SlotRule } from "./slot-profiles.data";
