import { FALLBACK_PROFILE, getProfile as getKnownProfile } from "../../agent/core/profiles.ts";

export { PROFILES, type PlatformProfile } from "../../agent/core/profiles.ts";

export function getProfile(platform: string) {
  return getKnownProfile(platform) ?? FALLBACK_PROFILE;
}
