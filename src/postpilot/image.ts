// postpilot.image — AI 生图（薄客户端）
//
// 设计约束（对应 T9 / ADR-0002 / PRD A7）：
// - 扩展只带 license token；扣费、额度、区域合规判定、去痕策略一律在 Web 后端。
// - 价格绝不硬编码：预计费用从后端 `GET /v1/pricing`（价格册）动态拉取并缓存。
// - 自动保存绝不触发生成/扣费：本模块只被显式用户动作（点「AI 配图」并确认费用）调用。
// - 同参去重：请求带稳定的 draftId，后端按 prompt+model+size+quality+seed+draftId 幂等；
//   客户端另做「同参 in-flight / 结果」去重，避免重复点击重复请求。
import { Storage } from "@plasmohq/storage";

export const IMAGE_CONFIG_KEY = "postpilot.image";
export const IMAGE_PRICE_TTL_MS = 10 * 60 * 1000;

export interface ImageTraceConfig {
  enabled?: boolean; // 是否做去痕（后端默认 L1 元数据；此处仅作开关提示）
  gifMask?: boolean; // GIF 可见水印 L2（海外可选）
}

export interface PriceTier {
  name?: string;
  credits: number;
  retail_cny: number;
  chain?: string[];
  default?: string;
  overseas_only?: boolean;
}

export interface PriceSnapshot {
  currency: string;
  updatedAt: string;
  tiers: Record<string, PriceTier>;
  providers?: Record<string, { channel?: string; cost?: Record<string, number> }>;
  traceCost?: Record<string, number>;
}

export interface PriceCache {
  snapshot: PriceSnapshot;
  fetchedAt: number;
}

export interface ImageConfig {
  mode?: "cloud" | "byok"; // 目前统一走后端网关（cloud）；byok 预留
  provider?: string; // 偏好 provider（可选；实际由 tier 的候选链决定）
  url: string; // Web 后端地址，如 http://127.0.0.1:8799
  token: string; // license token（扩展只带此令牌）
  trace?: ImageTraceConfig;
  priceCache?: PriceCache;
}

export class ImageApiError extends Error {
  code: string;
  status?: number;
  constructor(code: string, status?: number, message?: string) {
    super(message || code);
    this.name = "ImageApiError";
    this.code = code;
    this.status = status;
  }
}

const storage = new Storage({ area: "local" });
const trim = (u = "") => u.replace(/\/$/, "");

export async function getImageConfig(): Promise<ImageConfig> {
  return (await storage.get<ImageConfig>(IMAGE_CONFIG_KEY)) ?? { url: "", token: "" };
}

export async function saveImageConfig(config: ImageConfig): Promise<void> {
  await storage.set(IMAGE_CONFIG_KEY, config);
}

export function isImageConfigured(config: ImageConfig | null | undefined): boolean {
  return Boolean(config?.url && config.token);
}

/** 从后端价格册拉取（不硬编码）。 */
export async function fetchPricing(config: ImageConfig): Promise<PriceSnapshot> {
  if (!config.url) throw new ImageApiError("IMAGE_NOT_CONFIGURED", 0, "missing url");
  const res = await fetch(`${trim(config.url)}/v1/pricing`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new ImageApiError("PRICING_FAILED", res.status, `pricing ${res.status}`);
  return (await res.json()) as PriceSnapshot;
}

/**
 * 读取价格快照：默认走缓存（TTL 内）；refresh=true 强制刷新。
 * 刷新失败时退回旧缓存（可能为 null），绝不编造价格。
 */
export async function getPricing(config: ImageConfig, { refresh = false } = {}): Promise<PriceSnapshot | null> {
  const cache = config.priceCache;
  if (!refresh && cache && Date.now() - cache.fetchedAt < IMAGE_PRICE_TTL_MS) return cache.snapshot;
  try {
    const snapshot = await fetchPricing(config);
    await saveImageConfig({ ...config, priceCache: { snapshot, fetchedAt: Date.now() } });
    return snapshot;
  } catch {
    return cache?.snapshot ?? null;
  }
}

/** 预计零售价（来自价格册；拿不到返回 null，UI 应显示「—」且不允许确认）。 */
export function estimateRetailCny(snapshot: PriceSnapshot | null, tier: string): number | null {
  const t = snapshot?.tiers?.[tier];
  return t && typeof t.retail_cny === "number" ? t.retail_cny : null;
}

/** 商业档位名（与 T19 命名一致；UI 不出现「引流档」等内部黑话）。 */
export const IMAGE_TIER_LABELS: Record<string, string> = {
  entry: "轻享版",
  standard: "专业版",
  flagship: "旗舰版",
  invisible: "隐形水印重绘",
};
export const imageTierName = (id: string, fallback?: string): string => IMAGE_TIER_LABELS[id] || fallback || id;

/**
 * 内容 → 位置 的「按位出图」规划（POST /v1/plan-images）。只读、不扣费。
 * 传入页面上下文与目标槽位，返回每个位置的画面描述(prompt) + 已解析尺寸/安全区。
 */
export async function planImages(
  config: ImageConfig,
  opts: {
    context?: { title?: string; body?: string; topic?: string };
    targets: PlanTarget[];
    tier?: string;
  },
): Promise<PlanResult> {
  if (!config.url) throw new ImageApiError("IMAGE_NOT_CONFIGURED", 0);
  const res = await fetch(`${trim(config.url)}/v1/plan-images`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
    },
    body: JSON.stringify({ context: opts.context ?? {}, targets: opts.targets, tier: opts.tier || "standard" }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new ImageApiError("PLAN_FAILED", res.status, `plan ${res.status}`);
  return (await res.json()) as PlanResult;
}

export interface GenerateParams {
  prompt: string;
  size?: string;
  quality?: string;
  tier?: string;
  seed?: number;
  draftId?: string;
  levels?: string[];
  // 平台槽位尺寸（T12）：透传给后端 resolveSize → genSize，生成后按 outSize 后处理
  platform?: string;
  slot?: string;
  mode?: "ai" | "template" | "custom";
  ratio?: string;
  customW?: number;
  customH?: number;
}

export interface GenerateResult {
  bytes: Uint8Array;
  mime: string;
  taskId: string;
  provider?: string;
  channel?: string;
  deduped?: boolean;
  cost?: Record<string, number>;
  totalCostCny?: number;
  metadataReport?: unknown;
  trace?: unknown;
  usage?: unknown;
  declaration?: string | null;
  /** 后端尺寸解析：{ genSize, outSize:{w,h}, ratio, safeArea, validation } */
  size?: any;
  /** 合规标识对接包（GB 45438-2025；国内保留 AI 标识） */
  labeling?: unknown;
  /** 本次来源：subscription（我方订阅，计费）/ byok（自带 Key，免费）/ cli（本地 CLI 桥，免费） */
  source?: string;
}

export interface PlanTarget {
  platform: string;
  slot: string;
  label?: string;
  ratio?: string;
  style?: unknown;
}

export interface PlannedPosition {
  platform: string;
  slot: string;
  label?: string;
  ratio?: string;
  prompt: string;
  outSize?: { w: number; h: number };
  genSize?: string;
  safeArea?: unknown;
}

export interface PlanResult {
  contextSummary?: string;
  keywords?: string[];
  count?: number;
  plans?: any[];
  positions?: PlannedPosition[];
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as unknown as number[]);
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// 同参去重：会话内 in-flight 表 + 结果缓存（后端仍有幂等账本兜底）。
const inflight = new Map<string, Promise<GenerateResult>>();

export function generationKey(params: GenerateParams): string {
  return [
    params.prompt,
    params.size || "1024x1024",
    params.quality || "low",
    params.tier || "entry",
    params.seed ?? 0,
    params.draftId || "",
  ].join("|");
}

async function postGenerate(
  base: string,
  auth: Record<string, string>,
  params: GenerateParams,
): Promise<Record<string, any>> {
  const body = {
    prompt: params.prompt,
    quality: params.quality || "low",
    tier: params.tier || "entry",
    seed: params.seed ?? 0,
    draftId: params.draftId || "",
    entrypoint: "extension",
    ...(params.size ? { size: params.size } : {}),
    ...(params.platform ? { platform: params.platform } : {}),
    ...(params.slot ? { slot: params.slot } : {}),
    ...(params.mode ? { mode: params.mode } : {}),
    ...(params.ratio ? { ratio: params.ratio } : {}),
    ...(params.customW ? { customW: params.customW } : {}),
    ...(params.customH ? { customH: params.customH } : {}),
    ...(params.levels ? { levels: params.levels } : {}),
  };
  const res = await fetch(`${base}/v1/images`, {
    method: "POST",
    headers: { "content-type": "application/json", ...auth },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const code = payload?.error || `HTTP_${res.status}`;
    throw new ImageApiError(code, res.status, payload?.message || code);
  }
  return payload;
}

/**
 * 生成并去痕（同步；若后端返回非 done 则轮询 /v1/tasks/{id}），最后下载图片字节。
 * 失败时抛 ImageApiError（含 code/status），由调用方展示；不会扣费（后端保证失败不扣费）。
 */
export function generateImage(config: ImageConfig, params: GenerateParams): Promise<GenerateResult> {
  const key = generationKey(params);
  const existing = inflight.get(key);
  if (existing) return existing;
  const task = runGenerate(config, params).finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

async function runGenerate(config: ImageConfig, params: GenerateParams): Promise<GenerateResult> {
  if (!isImageConfigured(config)) throw new ImageApiError("IMAGE_NOT_CONFIGURED", 0);
  const base = trim(config.url);
  const auth = { authorization: `Bearer ${config.token}` };
  let out = await postGenerate(base, auth, params);

  // 异步后端：status 非 done 时轮询任务
  if (out?.status && out.status !== "done") {
    const taskId = out.taskId;
    const deadline = Date.now() + 90_000;
    while (out.status !== "done") {
      if (out.status === "failed" || out.status === "error") {
        throw new ImageApiError("GEN_FAILED", 500, out.error || "task failed");
      }
      if (Date.now() > deadline) throw new ImageApiError("GEN_TIMEOUT", 504, "generation timed out");
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const res = await fetch(`${base}/v1/tasks/${encodeURIComponent(taskId)}`, {
        headers: auth,
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new ImageApiError("TASK_FAILED", res.status);
      const body = await res.json();
      out = body?.result ?? body;
    }
  }

  const downloadUrl: string | undefined = out?.downloadUrl;
  if (!downloadUrl) throw new ImageApiError("NO_DOWNLOAD_URL", 500);
  const dl = await fetch(downloadUrl.startsWith("http") ? downloadUrl : `${base}${downloadUrl}`, {
    headers: auth,
    signal: AbortSignal.timeout(60_000),
  });
  if (!dl.ok) throw new ImageApiError("DOWNLOAD_FAILED", dl.status);
  const bytes = new Uint8Array(await dl.arrayBuffer());
  const mime = out?.object?.contentType || dl.headers.get("content-type") || "image/jpeg";
  return {
    bytes,
    mime,
    taskId: out.taskId || "",
    provider: out.provider,
    channel: out.channel,
    deduped: out.deduped,
    cost: out.cost,
    totalCostCny: out.totalCostCny,
    metadataReport: out.metadataReport,
    trace: out.trace,
    usage: out.usage,
    declaration: out.declaration ?? null,
    size: out.size ?? null,
    labeling: out.labeling ?? null,
  };
}
