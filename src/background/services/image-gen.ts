// 生图消息处理器（工作台批量 + 平台内嵌槽位 + 价格/遥测）。
// 扩展页/内容脚本通过 action 让后台 service worker 调用 Web 后端；后台只带 license token，
// 扣费/合规判定完全在后端。返回 base64 以兼容 chrome.runtime JSON 消息序列化。
import {
  type GenerateResult,
  ImageApiError,
  bytesToBase64,
  generateImage,
  getImageConfig,
  getPricing,
  planImages,
} from "~postpilot/image";
import {
  generateViaByokKey,
  generateViaCliBridge,
  getByokConfig,
  getCliConfig,
  getPreferredSource,
  isByokReady,
  isCliReady,
  probeCliBridge,
} from "~postpilot/image-source";
import { getSlotProfileBundle } from "~postpilot/slot-profile";

export const GENERATE_IMAGE_ACTION = "MULTIPOST_EXTENSION_GENERATE_IMAGE";
export const INLINE_IMAGE_ACTION = "MULTIPOST_EXTENSION_INLINE_IMAGE";
export const IMAGE_PRICING_ACTION = "MULTIPOST_EXTENSION_IMAGE_PRICING";
export const SLOT_PROFILES_ACTION = "MULTIPOST_EXTENSION_SLOT_PROFILES";
export const SLOT_TELEMETRY_ACTION = "MULTIPOST_EXTENSION_SLOT_TELEMETRY";
export const CLI_HEALTH_ACTION = "MULTIPOST_EXTENSION_CLI_HEALTH";
export const IMAGE_SOURCE_INFO_ACTION = "MULTIPOST_EXTENSION_IMAGE_SOURCE_INFO";

function serialize(result: GenerateResult) {
  return {
    bytesBase64: bytesToBase64(result.bytes),
    mime: result.mime,
    taskId: result.taskId,
    provider: result.provider,
    channel: result.channel,
    deduped: result.deduped,
    cost: result.cost,
    totalCostCny: result.totalCostCny,
    metadataReport: result.metadataReport,
    usage: result.usage,
    declaration: result.declaration ?? null,
    size: result.size ?? null,
    labeling: result.labeling ?? null,
    source: result.source ?? "subscription",
  };
}

function errorPayload(error: unknown) {
  const err = error as ImageApiError;
  return {
    ok: false,
    error: { code: err?.code || "GENERATE_FAILED", status: err?.status, message: err?.message || "generation failed" },
  };
}

function fallbackPrompt(data: Record<string, any>): string {
  const ctx = data.context || {};
  const topic = String(ctx.title || ctx.topic || ctx.body || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  const where = [data.platform, data.label || data.slot].filter(Boolean).join(" · ");
  return `为「${where || "社交平台配图"}」生成配图。${topic ? `主题：${topic}。` : ""}画面干净、主体明确、色彩协调，不含任何文字、Logo 或水印。`;
}

// 按来源统一路由：subscription（我方订阅，计费）/ byok（自带 Key，免费）/ cli（本地 CLI 桥，免费）
async function runBySource(data: Record<string, any>): Promise<GenerateResult> {
  const source = data?.source || "subscription";
  if (source === "byok") {
    const cfg = await getByokConfig();
    if (!isByokReady(cfg)) throw new ImageApiError("BYOK_NOT_CONFIGURED", 0, "byok key not configured");
    return generateViaByokKey(cfg, data as any);
  }
  if (source === "cli") {
    const cfg = await getCliConfig();
    if (!isCliReady(cfg)) throw new ImageApiError("CLI_NOT_CONFIGURED", 0, "cli bridge not configured");
    return generateViaCliBridge(cfg, data as any);
  }
  return generateImage(await getImageConfig(), data as any);
}

export function imageGenMessageHandler(request, _sender, sendResponse): boolean {
  if (!request || typeof request !== "object") return false;

  if (request.action === GENERATE_IMAGE_ACTION) {
    (async () => {
      try {
        const data = request.data || {};
        if (typeof data.prompt !== "string" || !data.prompt.trim()) {
          sendResponse({ ok: false, error: { code: "INVALID_PROMPT", message: "prompt required" } });
          return;
        }
        const result = await runBySource(data);
        sendResponse({ ok: true, result: serialize(result) });
      } catch (error) {
        console.error("PostPilot image generation failed", (error as ImageApiError)?.code || "Error");
        sendResponse(errorPayload(error));
      }
    })();
    return true;
  }

  if (request.action === INLINE_IMAGE_ACTION) {
    (async () => {
      try {
        const data = request.data || {};
        const source = data.source || "subscription";
        let prompt: string = typeof data.prompt === "string" ? data.prompt.trim() : "";
        let ratio: string | undefined = data.ratio;
        // 内容 → 位置 规划（只读不扣费；仅订阅来源走我方 plan-images）；失败/免费来源回退本地提示词
        if (!prompt && source === "subscription") {
          try {
            const config = await getImageConfig();
            const plan = await planImages(config, {
              context: data.context || {},
              targets: [{ platform: data.platform, slot: data.slot, label: data.label, ratio: data.ratio }],
              tier: data.tier || "standard",
            });
            const p0 = plan?.plans?.[0] || plan?.positions?.[0];
            if (p0?.prompt) prompt = p0.prompt;
            if (p0?.ratio) ratio = p0.ratio;
          } catch (planError) {
            console.warn("PostPilot plan-images unavailable; using local prompt", (planError as Error)?.name);
          }
        }
        if (!prompt) prompt = fallbackPrompt(data);
        const result = await runBySource({
          source,
          prompt,
          tier: data.tier || "standard",
          platform: data.platform,
          slot: data.slot,
          mode: "ai",
          ratio,
          draftId: data.draftId,
          quality: data.quality || "low",
          size: data.size,
        });
        sendResponse({ ok: true, result: serialize(result), plan: { prompt, ratio } });
      } catch (error) {
        console.error("PostPilot inline image failed", (error as ImageApiError)?.code || "Error");
        sendResponse(errorPayload(error));
      }
    })();
    return true;
  }

  if (request.action === IMAGE_PRICING_ACTION) {
    (async () => {
      try {
        const config = await getImageConfig();
        const snapshot = await getPricing(config, { refresh: false });
        sendResponse({ ok: true, configured: Boolean(config?.url && config.token), pricing: snapshot });
      } catch (_error) {
        sendResponse({ ok: false, configured: false, pricing: null });
      }
    })();
    return true;
  }

  if (request.action === SLOT_PROFILES_ACTION) {
    (async () => {
      try {
        const config = await getImageConfig();
        const result = await getSlotProfileBundle(config, { force: Boolean(request.data?.force) });
        sendResponse({ ok: true, bundle: result.bundle, source: result.source });
      } catch (error) {
        sendResponse({ ok: false, error: String((error as Error)?.message || error) });
      }
    })();
    return true;
  }

  if (request.action === SLOT_TELEMETRY_ACTION) {
    (async () => {
      try {
        const config = await getImageConfig();
        const base = (config?.url || "").replace(/\/$/, "");
        if (base) {
          // 匿名遥测：不含稿件内容/图片，仅平台·槽位·是否命中·阶段
          await fetch(`${base}/v1/slot-telemetry`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
            },
            body: JSON.stringify(request.data || {}),
            signal: AbortSignal.timeout(5000),
          }).catch(() => undefined);
        }
        sendResponse({ ok: true });
      } catch {
        sendResponse({ ok: true });
      }
    })();
    return true;
  }

  if (request.action === CLI_HEALTH_ACTION) {
    (async () => {
      try {
        const cfg = await getCliConfig();
        const health = await probeCliBridge(cfg);
        sendResponse({ ok: true, health });
      } catch (error) {
        sendResponse({
          ok: false,
          error: (error as ImageApiError)?.code || (error as Error)?.message || "CLI_HEALTH_FAILED",
        });
      }
    })();
    return true;
  }

  if (request.action === IMAGE_SOURCE_INFO_ACTION) {
    (async () => {
      try {
        const byok = await getByokConfig();
        const cli = await getCliConfig();
        const preferred = await getPreferredSource();
        sendResponse({
          ok: true,
          preferred,
          byok: { provider: byok.provider, baseUrl: byok.baseUrl, model: byok.model, ready: isByokReady(byok) },
          cli: { bridgeUrl: cli.bridgeUrl, tool: cli.tool, ready: isCliReady(cli) },
        });
      } catch (_error) {
        sendResponse({ ok: false });
      }
    })();
    return true;
  }

  return false;
}
