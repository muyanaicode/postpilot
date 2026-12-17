import type { SyncData } from "~sync/common";

export function mergePreparedPlatformAssets(
  confirmed: SyncData["variants"],
  prepared: SyncData["variants"],
): SyncData["variants"] {
  const merged: NonNullable<SyncData["variants"]> = { ...(confirmed ?? {}) };
  for (const [platform, preparedVariant] of Object.entries(prepared ?? {})) {
    if (!preparedVariant || typeof preparedVariant !== "object") continue;
    const preparedObj = preparedVariant as Record<string, unknown>;
    const confirmedVariant = merged[platform];
    const next: Record<string, unknown> = {
      ...(confirmedVariant && typeof confirmedVariant === "object" ? confirmedVariant : {}),
    };
    for (const key of ["video", "cover", "verticalCover", "horizontalCover"] as const) {
      if (preparedObj[key] !== undefined) next[key] = preparedObj[key];
    }
    if (preparedObj.platformAssets && typeof preparedObj.platformAssets === "object") {
      next.platformAssets = preparedObj.platformAssets as Record<string, unknown>;
    }
    merged[platform] = next;
  }
  return merged;
}
