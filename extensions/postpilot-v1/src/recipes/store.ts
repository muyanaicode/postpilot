// PostPilot v1.0 — Signed Cloud DOM Recipe Store (chrome.storage.local + localStorage fallback).
import builtinBundle from "./builtin-recipes.signed.json";
import { TRUSTED_RECIPE_PUBLIC_KEYS } from "./public-keys";
import type { PlatformDomRecipe, SignedDomRecipeEnvelope } from "./types";
import { verifyRecipeEnvelopeWeb } from "./verify";

const STORAGE_KEY = "postpilot.v1.signedRecipes";
export const DEFAULT_RECIPE_CLOUD_URL = "https://studio.pulseagent.io/v1/dom-recipes";

export interface ActiveRecipeState {
  envelope: SignedDomRecipeEnvelope;
  source: "cloud" | "cache" | "builtin";
  verified: true;
  syncedAt: number;
}

async function readLocal<T>(key: string): Promise<T | null> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    const bag = await chrome.storage.local.get(key);
    return (bag[key] as T) ?? null;
  }
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

async function writeLocal(key: string, value: unknown): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ [key]: value });
    return;
  }
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota in preview
  }
}

export async function getActiveRecipeState(): Promise<ActiveRecipeState> {
  const builtinCheck = await verifyRecipeEnvelopeWeb(builtinBundle, TRUSTED_RECIPE_PUBLIC_KEYS, 0);
  if (!builtinCheck.ok) {
    throw new Error(`BUILTIN_RECIPE_CORRUPT:${builtinCheck.code}`);
  }
  const cached = await readLocal<{ envelope: SignedDomRecipeEnvelope; syncedAt: number }>(STORAGE_KEY);
  if (cached?.envelope) {
    const cachedCheck = await verifyRecipeEnvelopeWeb(
      cached.envelope,
      TRUSTED_RECIPE_PUBLIC_KEYS,
      builtinCheck.envelope.version,
    );
    if (cachedCheck.ok) {
      return {
        envelope: cachedCheck.envelope,
        source: "cache",
        verified: true,
        syncedAt: cached.syncedAt || Date.now(),
      };
    }
  }
  return {
    envelope: builtinCheck.envelope,
    source: "builtin",
    verified: true,
    syncedAt: Date.now(),
  };
}

export async function installVerifiedEnvelope(envelope: unknown): Promise<ActiveRecipeState> {
  const current = await getActiveRecipeState();
  const checked = await verifyRecipeEnvelopeWeb(envelope, TRUSTED_RECIPE_PUBLIC_KEYS, current.envelope.version);
  if (!checked.ok) {
    throw new Error(`${checked.code}:${checked.message}`);
  }
  const syncedAt = Date.now();
  await writeLocal(STORAGE_KEY, { envelope: checked.envelope, syncedAt });
  return {
    envelope: checked.envelope,
    source: "cloud",
    verified: true,
    syncedAt,
  };
}

export async function syncRecipesFromCloud(endpointUrl = DEFAULT_RECIPE_CLOUD_URL): Promise<ActiveRecipeState> {
  const response = await fetch(endpointUrl, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new Error(`RECIPE_CLOUD_HTTP_${response.status}`);
  }
  const remote = (await response.json()) as unknown;
  return installVerifiedEnvelope(remote);
}

export async function findPlatformRecipe(platformId: string): Promise<PlatformDomRecipe | undefined> {
  const state = await getActiveRecipeState();
  return state.envelope.payload.platforms.find((p) => p.platformId === platformId);
}
