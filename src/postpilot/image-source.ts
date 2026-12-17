// image-source — BYOK 免费版统一 provider 抽象。
// 三类来源：
//   subscription：我方订阅网关（计费，走 image.ts generateImage，见 background 路由）
//   byok：用户自带 API Key，浏览器/客户端直连 OpenAI/xAI/Google 图片接口（免费、不计我方额度、key 仅本机存储）
//   cli：本地 companion（localhost daemon）驱动用户已登录的 CLI 出图（免费，扩展不能直接 exec 二进制）
import { Storage } from "@plasmohq/storage";
import { type GenerateParams, type GenerateResult, ImageApiError } from "./image";

export type ImageSource = "subscription" | "byok" | "cli";

export interface ByokKeyConfig {
  provider: "openai" | "xai" | "google";
  baseUrl: string; // OpenAI 兼容根，如 https://api.openai.com/v1 / https://api.x.ai/v1 / Google generative base
  model: string; // 如 gpt-image-1 / grok-imagine-image-2.0 / gemini-2.5-flash-image
  apiKey: string; // 仅本地 chrome.storage，不上传我方服务器
}

export interface CliBridgeConfig {
  bridgeUrl: string; // 本地 daemon，如 http://127.0.0.1:8791
  token: string; // 本地桥鉴权 token
  tool: string; // 目标 CLI：imagemagick / codex / grok / gemini / auto
}

export const BYOK_KEY = "postpilot.image.byok";
export const CLI_KEY = "postpilot.image.cli";
export const SOURCE_KEY = "postpilot.image.source";

const storage = new Storage({ area: "local" });
const trim = (u = "") => u.replace(/\/+$/, "");

export const byokDefaults: ByokKeyConfig = {
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-image-1",
  apiKey: "",
};
export const cliDefaults: CliBridgeConfig = { bridgeUrl: "http://127.0.0.1:8791", token: "", tool: "auto" };

export async function getByokConfig(): Promise<ByokKeyConfig> {
  return { ...byokDefaults, ...((await storage.get<ByokKeyConfig>(BYOK_KEY)) || {}) };
}
export async function saveByokConfig(cfg: ByokKeyConfig): Promise<void> {
  await storage.set(BYOK_KEY, cfg);
}
export async function getCliConfig(): Promise<CliBridgeConfig> {
  return { ...cliDefaults, ...((await storage.get<CliBridgeConfig>(CLI_KEY)) || {}) };
}
export async function saveCliConfig(cfg: CliBridgeConfig): Promise<void> {
  await storage.set(CLI_KEY, cfg);
}
export async function getPreferredSource(): Promise<ImageSource> {
  const v = await storage.get<string>(SOURCE_KEY);
  return v === "byok" || v === "cli" || v === "subscription" ? (v as ImageSource) : "subscription";
}
export async function savePreferredSource(source: ImageSource): Promise<void> {
  await storage.set(SOURCE_KEY, source);
}

export const isByokReady = (cfg: ByokKeyConfig | null | undefined) => Boolean(cfg?.apiKey && cfg.baseUrl && cfg.model);
export const isCliReady = (cfg: CliBridgeConfig | null | undefined) => Boolean(cfg?.bridgeUrl && cfg.token);

const FREE_USAGE = { retailCny: 0, credits: 0, free: true };
function freeResult(
  bytes: Uint8Array,
  mime: string,
  source: string,
  provider: string,
  extra: Partial<GenerateResult> = {},
): GenerateResult {
  return {
    bytes,
    mime: mime || "image/png",
    taskId: "",
    provider,
    source,
    cost: {},
    totalCostCny: 0,
    usage: { ...FREE_USAGE, source },
    metadataReport: { note: "自付来源（自带密钥 / 本地命令行）：不计入云端工作台额度。" },
    ...extra,
  };
}

function pickOpenAiSize(params: GenerateParams): string {
  // 平台比例 → provider 支持的尺寸（尽量接近）
  const ratio = params.ratio ? String(params.ratio) : "";
  const m = ratio.match(/^(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)$/);
  const r = m ? Number(m[1]) / Number(m[2]) : 1;
  if (r >= 1.25) return "1536x1024";
  if (r <= 0.8) return "1024x1536";
  return params.size && /^\d+x\d+$/.test(params.size) ? params.size : "1024x1024";
}

/** ① BYOK：用用户自带 Key 直连图片接口（OpenAI / xAI 走 OpenAI 兼容 /images/generations；Google 走 generateContent）。 */
export async function generateViaByokKey(cfg: ByokKeyConfig, params: GenerateParams): Promise<GenerateResult> {
  if (!isByokReady(cfg)) throw new ImageApiError("BYOK_NOT_CONFIGURED", 0, "missing api key / base / model");
  const provider = cfg.provider || "openai";
  if (provider === "google") return generateViaGoogle(cfg, params);

  const base = trim(cfg.baseUrl || "https://api.openai.com/v1");
  const size = pickOpenAiSize(params);
  const body = {
    model: cfg.model,
    prompt: params.prompt,
    n: 1,
    size,
    response_format: "b64_json",
  };
  let res: Response;
  try {
    res = await fetch(`${base}/images/generations`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    throw new ImageApiError("BYOK_NETWORK", 0, (error as Error)?.message || "network");
  }
  const payload: any = await res.json().catch(() => null);
  if (!res.ok)
    throw new ImageApiError(
      payload?.error?.code || `BYOK_HTTP_${res.status}`,
      res.status,
      payload?.error?.message || `provider ${res.status}`,
    );
  const item = payload?.data?.[0];
  const bytes = item?.b64_json
    ? b64ToBytes(item.b64_json)
    : item?.url
      ? new Uint8Array(await (await fetch(item.url)).arrayBuffer())
      : null;
  if (!bytes) throw new ImageApiError("BYOK_EMPTY", 500, "provider returned no image");
  return freeResult(bytes, "image/png", "byok", cfg.model);
}

async function generateViaGoogle(cfg: ByokKeyConfig, params: GenerateParams): Promise<GenerateResult> {
  const base = trim(cfg.baseUrl || "https://generativelanguage.googleapis.com/v1beta");
  const model = cfg.model || "gemini-2.5-flash-image";
  const url = `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
  const body = {
    contents: [{ role: "user", parts: [{ text: params.prompt }] }],
    generationConfig: { responseModalities: ["IMAGE"] },
  };
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const payload: any = await res.json().catch(() => null);
  if (!res.ok)
    throw new ImageApiError(
      payload?.error?.status || `GOOGLE_HTTP_${res.status}`,
      res.status,
      payload?.error?.message || `google ${res.status}`,
    );
  const parts = payload?.candidates?.[0]?.content?.parts || [];
  const inline = parts.find((p: any) => p?.inlineData?.data || p?.inline_data?.data);
  const data = inline?.inlineData?.data || inline?.inline_data?.data;
  const mime = inline?.inlineData?.mimeType || inline?.inline_data?.mime_type || "image/png";
  if (!data) throw new ImageApiError("GOOGLE_EMPTY", 500, "google returned no image");
  return freeResult(b64ToBytes(data), mime, "byok", model);
}

/** ② CLI：调用本地 companion（localhost daemon），由它驱动用户已登录的 CLI 出图。扩展不直接 exec。 */
export async function generateViaCliBridge(cfg: CliBridgeConfig, params: GenerateParams): Promise<GenerateResult> {
  if (!isCliReady(cfg)) throw new ImageApiError("CLI_NOT_CONFIGURED", 0, "missing bridge url / token");
  const base = trim(cfg.bridgeUrl);
  let res: Response;
  try {
    res = await fetch(`${base}/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
      body: JSON.stringify({
        tool: cfg.tool || "auto",
        prompt: params.prompt,
        size: params.size,
        ratio: params.ratio,
        quality: params.quality,
      }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (error) {
    throw new ImageApiError("CLI_BRIDGE_UNREACHABLE", 0, (error as Error)?.message || "bridge unreachable");
  }
  const payload: any = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    const code = payload?.error || `CLI_HTTP_${res.status}`;
    throw new ImageApiError(code, res.status, payload?.reason || payload?.message || code);
  }
  const bytes = payload.b64 ? b64ToBytes(payload.b64) : null;
  if (!bytes) throw new ImageApiError("CLI_EMPTY", 500, "bridge returned no image");
  return freeResult(bytes, payload.mime || "image/png", "cli", payload.tool || cfg.tool);
}

export async function probeCliBridge(cfg: CliBridgeConfig): Promise<any> {
  const base = trim(cfg.bridgeUrl);
  const res = await fetch(`${base}/health`, {
    headers: cfg.token ? { authorization: `Bearer ${cfg.token}` } : {},
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new ImageApiError(`CLI_HEALTH_${res.status}`, res.status);
  return res.json();
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
