// PostPilot v1.0 — PLG Quota Gate, Dynamic Single-Source Lifetime Buyout Offers & License Activation.
// All quotas and buyout prices flow dynamically from apps/studio /v1/plg/offers with single-source offline seed fallback.
import { PRICE_BOOK_SEED } from "../../../../apps/studio/src/price_book.seed.mjs";
import { getStudioBaseUrl } from "./telemetry";

export interface PlgOfferPlan {
  id: string;
  name: string;
  nameZh: string;
  nameEn: string;
  maxDevices: number;
  bonusCredits: number;
  scheduleEnabled: boolean;
  agentAutomationEnabled: boolean;
  activePhase: string;
  phaseLabel: string;
  priceUsd: number;
  priceCny: number;
  seatCap: number;
  activatedSeats: number;
  remainingSeats: number | null;
  checkoutUrl: string;
}

export interface PlgOffersSnapshot {
  schema: "postpilot.plg-offers/v1";
  lang: "zh" | "en";
  updatedAt: string;
  free: {
    id: string;
    dailyDeliveries: number;
    maxPlatformsPerDelivery: number;
    scheduleEnabled: boolean;
    agentAutomationEnabled: boolean;
  };
  plans: PlgOfferPlan[];
  planMap: Record<string, PlgOfferPlan>;
  referral: {
    referrerBonusCredits: number;
    inviteeBonusCredits: number;
  };
}

export interface ActiveLicenseState {
  planId: "free" | "pro_lifetime" | "studio_lifetime";
  planNameZh: string;
  planNameEn: string;
  token?: string;
  tenantId?: string;
  maxDevices: number;
  usedDevices: number;
  scheduleEnabled: boolean;
  agentAutomationEnabled: boolean;
  balance?: number;
  activatedAt?: number;
}

export interface PlgLocalState {
  installId: string;
  deviceFp: string;
  license: ActiveLicenseState;
  dailyUsage: {
    date: string;
    count: number;
  };
  efficiencySignatureEnabled: boolean;
}

export interface DeliveryGateResult {
  allowed: boolean;
  reason?: "MAX_PLATFORMS_EXCEEDED" | "SCHEDULE_REQUIRES_PRO" | "DAILY_QUOTA_REACHED";
}

const PLG_STATE_KEY = "postpilot.v1.plgState";
const PLG_OFFERS_CACHE_KEY = "postpilot.v1.plgOffers";

function todayKey(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function randomHex(len = 12): string {
  const bytes = new Uint8Array(Math.ceil(len / 2));
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, len);
}

async function readLocal<T>(key: string, fallback: T): Promise<T> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    const bag = await chrome.storage.local.get(key);
    return (bag[key] as T) ?? fallback;
  }
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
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
    // Ignore preview quota limits
  }
}

export function buildOfflineOffersSnapshot(lang: "zh" | "en" = "zh"): PlgOffersSnapshot {
  const seed = PRICE_BOOK_SEED.postpilot_plg;
  const plans: PlgOfferPlan[] = [];
  const planMap: Record<string, PlgOfferPlan> = {};

  for (const [id, spec] of Object.entries(seed.plans)) {
    const activePhase = spec.active_phase || "founders";
    const phase = spec.phases[activePhase] || Object.values(spec.phases)[0];
    const seatCap = Number(phase?.seat_cap || 0);
    const item: PlgOfferPlan = {
      id,
      name: lang === "en" ? spec.name_en : spec.name_zh,
      nameZh: spec.name_zh,
      nameEn: spec.name_en,
      maxDevices: Number(spec.max_devices),
      bonusCredits: Number(spec.bonus_credits),
      scheduleEnabled: Boolean(spec.schedule_enabled),
      agentAutomationEnabled: Boolean(spec.agent_automation_enabled),
      activePhase,
      phaseLabel: lang === "en" ? phase.label_en : phase.label_zh,
      priceUsd: Number(phase.usd),
      priceCny: Number(phase.cny),
      seatCap,
      activatedSeats: 0,
      remainingSeats: seatCap > 0 ? seatCap : null,
      checkoutUrl: `${seed.checkout_base_url}?plan=${encodeURIComponent(id)}&phase=${encodeURIComponent(activePhase)}`,
    };
    plans.push(item);
    planMap[id] = item;
  }

  return {
    schema: "postpilot.plg-offers/v1",
    lang,
    updatedAt: seed.updated_at,
    free: {
      id: seed.free.id,
      dailyDeliveries: Number(seed.free.daily_deliveries),
      maxPlatformsPerDelivery: Number(seed.free.max_platforms_per_delivery),
      scheduleEnabled: Boolean(seed.free.schedule_enabled),
      agentAutomationEnabled: Boolean(seed.free.agent_automation_enabled),
    },
    plans,
    planMap,
    referral: {
      referrerBonusCredits: Number(seed.referral.referrer_bonus_credits),
      inviteeBonusCredits: Number(seed.referral.invitee_bonus_credits),
    },
  };
}

export async function loadPlgState(): Promise<PlgLocalState> {
  const existing = await readLocal<PlgLocalState | null>(PLG_STATE_KEY, null);
  const today = todayKey();
  if (existing?.installId && existing?.deviceFp && existing?.license) {
    if (existing.dailyUsage?.date !== today) {
      const rolled: PlgLocalState = {
        ...existing,
        dailyUsage: { date: today, count: 0 },
      };
      await writeLocal(PLG_STATE_KEY, rolled);
      return rolled;
    }
    return existing;
  }
  const installId = `pp_inst_${randomHex(12)}`;
  const deviceFp = `pp_dev_${randomHex(16)}`;
  const initial: PlgLocalState = {
    installId,
    deviceFp,
    license: {
      planId: "free",
      planNameZh: "免费体验版",
      planNameEn: "Free Tier",
      maxDevices: 1,
      usedDevices: 1,
      scheduleEnabled: false,
      agentAutomationEnabled: false,
    },
    dailyUsage: { date: today, count: 0 },
    efficiencySignatureEnabled: false,
  };
  await writeLocal(PLG_STATE_KEY, initial);
  void emitPlgEvent("install", { planId: "free" }, initial);
  return initial;
}

export function getTodayUsageCount(state: PlgLocalState): number {
  return state.dailyUsage?.date === todayKey() ? Number(state.dailyUsage.count || 0) : 0;
}

export function buildReferralCode(installId: string): string {
  const clean = installId.replace(/^pp_inst_/, "").slice(0, 10) || "postpilot";
  return `ref_${clean}`;
}

export interface BillingReadinessSnapshot {
  configured: boolean;
  mode: "company_pay" | "direct_stripe" | "unconfigured";
  channels: {
    wechat: boolean;
    stripe: boolean;
  };
  studioBaseUrl: string;
}

export async function fetchBillingReadiness(): Promise<BillingReadinessSnapshot | null> {
  try {
    const base = await getStudioBaseUrl();
    const res = await fetch(`${base}/v1/billing/readiness`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as Partial<BillingReadinessSnapshot>;
    return {
      configured: Boolean(json.configured),
      mode: json.mode === "company_pay" || json.mode === "direct_stripe" ? json.mode : "unconfigured",
      channels: {
        wechat: Boolean(json.channels?.wechat),
        stripe: Boolean(json.channels?.stripe),
      },
      studioBaseUrl: base,
    };
  } catch {
    return null;
  }
}

export async function fetchPlgOffers(lang: "zh" | "en" = "zh"): Promise<PlgOffersSnapshot> {
  try {
    const base = await getStudioBaseUrl();
    const res = await fetch(`${base}/v1/plg/offers?lang=${lang}`, {
      signal: AbortSignal.timeout(3500),
    });
    if (res.ok) {
      const json = (await res.json()) as PlgOffersSnapshot;
      if (json?.schema === "postpilot.plg-offers/v1" && Array.isArray(json.plans)) {
        await writeLocal(PLG_OFFERS_CACHE_KEY, json);
        return json;
      }
    }
  } catch {
    // Offline fallback below
  }
  const cached = await readLocal<PlgOffersSnapshot | null>(PLG_OFFERS_CACHE_KEY, null);
  if (cached?.schema === "postpilot.plg-offers/v1" && cached.lang === lang) {
    return cached;
  }
  return buildOfflineOffersSnapshot(lang);
}

export function evaluateDeliveryGate(
  state: PlgLocalState,
  offers: PlgOffersSnapshot,
  params: { platformCount: number; autoPublish: boolean },
): DeliveryGateResult {
  if (state.license.planId !== "free") {
    return { allowed: true };
  }
  if (params.platformCount > offers.free.maxPlatformsPerDelivery) {
    return { allowed: false, reason: "MAX_PLATFORMS_EXCEEDED" };
  }
  if (params.autoPublish && !offers.free.scheduleEnabled) {
    return { allowed: false, reason: "SCHEDULE_REQUIRES_PRO" };
  }
  if (getTodayUsageCount(state) >= offers.free.dailyDeliveries) {
    return { allowed: false, reason: "DAILY_QUOTA_REACHED" };
  }
  return { allowed: true };
}

export async function recordDeliveryUsage(): Promise<PlgLocalState> {
  const current = await loadPlgState();
  const today = todayKey();
  const count = current.dailyUsage?.date === today ? Number(current.dailyUsage.count || 0) + 1 : 1;
  const next: PlgLocalState = {
    ...current,
    dailyUsage: { date: today, count },
  };
  await writeLocal(PLG_STATE_KEY, next);
  return next;
}

export async function setEfficiencySignature(enabled: boolean): Promise<PlgLocalState> {
  const current = await loadPlgState();
  const next: PlgLocalState = {
    ...current,
    efficiencySignatureEnabled: enabled,
  };
  await writeLocal(PLG_STATE_KEY, next);
  return next;
}

export async function emitPlgEvent(
  eventName:
    | "install"
    | "first_draft_adapted"
    | "quota_wall_shown"
    | "buyout_checkout_clicked"
    | "license_activated"
    | "referral_copied",
  meta: Record<string, unknown> = {},
  stateOverride?: PlgLocalState,
): Promise<void> {
  try {
    const st = stateOverride || (await loadPlgState());
    const base = await getStudioBaseUrl();
    await fetch(`${base}/v1/plg/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        eventName,
        installId: st.installId,
        planId: st.license.planId,
        refCode: buildReferralCode(st.installId),
        meta,
      }),
      signal: AbortSignal.timeout(3500),
    });
  } catch {
    // Non-fatal PLG funnel telemetry
  }
}

export interface LicenseActivationOutcome {
  ok: boolean;
  state?: PlgLocalState;
  bonusCreditsGranted?: number;
  referralBonusGranted?: number;
  alreadyActivated?: boolean;
  error?: string;
}

export async function activateLifetimeLicense(token: string, refCode?: string): Promise<LicenseActivationOutcome> {
  const cleanToken = token.trim();
  if (!cleanToken.startsWith("lic_")) {
    return { ok: false, error: "授权码必须以 lic_ 开头，请核对后重试。" };
  }
  const current = await loadPlgState();
  try {
    const base = await getStudioBaseUrl();
    const res = await fetch(`${base}/v1/licenses/activate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: cleanToken,
        deviceFp: current.deviceFp,
        refCode: refCode?.trim() || undefined,
      }),
      signal: AbortSignal.timeout(6000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      message?: string;
      tenantId?: string;
      planId?: "pro_lifetime" | "studio_lifetime";
      planNameZh?: string;
      planNameEn?: string;
      maxDevices?: number;
      usedDevices?: number;
      scheduleEnabled?: boolean;
      agentAutomationEnabled?: boolean;
      bonusCreditsGranted?: number;
      referralBonusGranted?: number;
      alreadyActivated?: boolean;
      balance?: number;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.message || data.error || `激活失败（HTTP ${res.status}）` };
    }
    const next: PlgLocalState = {
      ...current,
      license: {
        planId: data.planId === "studio_lifetime" ? "studio_lifetime" : "pro_lifetime",
        planNameZh: data.planNameZh || "Pro 创作者终身买断版",
        planNameEn: data.planNameEn || "Pro Creator Lifetime",
        token: cleanToken,
        tenantId: data.tenantId,
        maxDevices: Number(data.maxDevices || 2),
        usedDevices: Number(data.usedDevices || 1),
        scheduleEnabled: Boolean(data.scheduleEnabled),
        agentAutomationEnabled: Boolean(data.agentAutomationEnabled),
        balance: typeof data.balance === "number" ? data.balance : undefined,
        activatedAt: Date.now(),
      },
    };
    await writeLocal(PLG_STATE_KEY, next);
    void emitPlgEvent(
      "license_activated",
      { planId: next.license.planId, usedDevices: next.license.usedDevices },
      next,
    );
    return {
      ok: true,
      state: next,
      bonusCreditsGranted: Number(data.bonusCreditsGranted || 0),
      referralBonusGranted: Number(data.referralBonusGranted || 0),
      alreadyActivated: Boolean(data.alreadyActivated),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "网络连接异常，请稍后再试",
    };
  }
}
