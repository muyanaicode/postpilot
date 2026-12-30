// Agentic MarTech Console 双品牌（PaibaoWork / PulseAgent）集成路由与常量。
// 遵循 D-027/D-028：零旧域依赖，按工作区偏好与语言自动路由至 console.paibaowork.com 或 console.pulseagent.io。

export const PAIBAOWORK_CONSOLE_ORIGIN = "https://console.paibaowork.com";
export const PAIBAOWORK_GEO_ORIGIN = "https://geo.paibaowork.com";
export const PULSEAGENT_CONSOLE_ORIGIN = "https://console.pulseagent.io";
export const PULSEAGENT_GEO_ORIGIN = "https://geo.pulseagent.io";

export const CONSOLE_BRAND_STORAGE_KEY = "postpilot.consoleBrand";
export const CONSOLE_TOKEN_STORAGE_KEY = "postpilot.consoleAgentToken";
export const STAGED_DRAFT_STORAGE_KEY = "postpilot.stagedDraftId";

export const FIRST_PARTY_CONSOLE_HOSTS = [
  "console.paibaowork.com",
  "geo.paibaowork.com",
  "sdr.paibaowork.com",
  "console.pulseagent.io",
  "geo.pulseagent.io",
  "sdr.pulseagent.io",
] as const;

export const GTM_SUITE_CTA_LABEL = "Agentic MarTech →";

export type ConsoleBrandPreference = "auto" | "paibaowork" | "pulseagent";
export type ActiveConsoleBrand = "paibaowork" | "pulseagent";
export type ConsoleSurface = "social" | "workspace" | "agents" | "geo-content" | "geo-operator" | "buy" | "help";

export function resolveConsoleBrand(preferred?: string | null, langOrLocale?: string | null): ActiveConsoleBrand {
  const normalized = (preferred || "").trim().toLowerCase();
  if (normalized === "pulseagent") return "pulseagent";
  if (normalized === "paibaowork") return "paibaowork";
  const lang = (langOrLocale || "").trim().toLowerCase().replace(/_/g, "-");
  if (lang === "zh-cn" || lang.startsWith("zh-cn-") || lang === "zh-hans" || lang.startsWith("zh-hans-")) {
    return "paibaowork";
  }
  return "pulseagent";
}

export function resolveConsoleOrigin(brand: ActiveConsoleBrand): string {
  return brand === "pulseagent" ? PULSEAGENT_CONSOLE_ORIGIN : PAIBAOWORK_CONSOLE_ORIGIN;
}

export function resolveConsoleSuiteUrl(options?: {
  preferredBrand?: string | null;
  lang?: string | null;
  surface?: ConsoleSurface;
}): string {
  const surface = options?.surface ?? "social";
  const envOverride = (typeof process !== "undefined" ? process.env?.PLASMO_PUBLIC_GTM_LANDING_URL : "")?.trim() || "";
  if (surface === "social" && envOverride && !/paibao\.ai/i.test(envOverride)) {
    return envOverride;
  }
  const brand = resolveConsoleBrand(options?.preferredBrand, options?.lang);
  if (surface === "geo-content" || surface === "geo-operator") {
    return `${brand === "pulseagent" ? PULSEAGENT_GEO_ORIGIN : PAIBAOWORK_GEO_ORIGIN}/geo-app/content`;
  }
  return `${resolveConsoleOrigin(brand)}/${surface}`;
}

export const GTM_LANDING_URL = resolveConsoleSuiteUrl({ preferredBrand: "pulseagent", surface: "social" });
