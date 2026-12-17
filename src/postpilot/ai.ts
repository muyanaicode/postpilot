import { Storage } from "@plasmohq/storage";
import { type Master, type Variant, ruleAdapt } from "./adapt";
import { t } from "./i18n";
import { buildChatBody, parseVariants } from "./llm";
import { getProfile } from "./profiles";

export const AI_CONFIG_KEY = "postpilot.ai";
export interface AiConfig {
  mode?: "cloud" | "byok"; // 缺省 cloud
  url: string; // cloud：postpilot-ai 网关地址
  token: string; // cloud：个人访问令牌
  byokBase?: string; // byok：任意 OpenAI 兼容地址（OpenAI / DeepSeek / OpenRouter / 本地 Ollama…）
  byokKey?: string; // byok：用户自己的 Key，只存本机扩展存储
  byokModel?: string;
}

const storage = new Storage({ area: "local" });
const TIMEOUT_MS = 45_000;
const trim = (u = "") => u.replace(/\/$/, "");

export const ruleAdaptAll = (master: Master, platforms: string[]) =>
  Object.fromEntries(platforms.map((p) => [p, ruleAdapt(master, getProfile(p))]));

async function viaCloud(cfg: AiConfig, req: object): Promise<Record<string, Variant>> {
  if (!cfg.url) throw new Error(t("ppErrNotConfigured"));
  const res = await fetch(`${trim(cfg.url)}/v1/adapt`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.token}` },
    body: JSON.stringify(req),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(t("ppErrStatus", res.status));
  return (await res.json()).variants ?? {};
}

async function viaByok(
  cfg: AiConfig,
  req: { master: Master; kind: string; platforms: { key: string }[] },
): Promise<Record<string, Variant>> {
  if (!cfg.byokBase || !cfg.byokModel) throw new Error(t("ppErrNotConfigured"));
  const res = await fetch(`${trim(cfg.byokBase)}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cfg.byokKey && { authorization: `Bearer ${cfg.byokKey}` }) },
    body: JSON.stringify(buildChatBody(cfg.byokModel, req)),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(t("ppErrStatus", res.status));
  const text = (await res.json()).choices?.[0]?.message?.content ?? "";
  return parseVariants(
    text,
    req.platforms.map((p) => p.key),
  );
}

// AI 适配；任何失败都抛出，由调用方降级到 ruleAdaptAll。结果再过一次规则硬约束。
export async function aiAdapt(
  master: Master,
  kind: "dynamic" | "article" | "video",
  platforms: string[],
  targetLanguages?: Record<string, string>,
): Promise<Record<string, Variant>> {
  const cfg = (await storage.get<AiConfig>(AI_CONFIG_KEY)) ?? { url: "", token: "" };
  const req = {
    master,
    kind,
    platforms: platforms.map((key) => ({
      key,
      profile: { ...getProfile(key), ...(targetLanguages?.[key] ? { lang: targetLanguages[key] } : {}) },
      targetLanguage: targetLanguages?.[key],
    })),
  };
  const variants = cfg.mode === "byok" ? await viaByok(cfg, req) : await viaCloud(cfg, req);
  return Object.fromEntries(platforms.map((p) => [p, ruleAdapt({ ...master, ...(variants[p] ?? {}) }, getProfile(p))]));
}
