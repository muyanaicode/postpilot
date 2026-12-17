/*
 * PostPilot：自定义 Webhook 发布。
 *
 * 该平台没有可打开的网页（上游曾把 multipost.app/about 当作注入页面），发布在后台
 * Service Worker 中直接执行（见 dynamic.ts 的 runInBackground 标记），因此这里
 * 不能依赖 document / window；结果通过 runtime 消息回传给发布弹窗。
 */
import type { DynamicData, SyncData } from "../common";
import { getExtraConfig } from "../extraconfig";

const PLATFORM_NAME = "DYNAMIC_WEBHOOK";

// 单个 Webhook 请求的超时（毫秒）
const WEBHOOK_TIMEOUT_MS = 15_000;

interface WebhookConfig {
  urls: string[];
}

export interface WebhookPublishResult {
  platformName: string;
  success: number;
  total: number;
  failedUrls: string[];
  requiresConfirmation?: boolean;
}

/** 发布弹窗（tabs/publish.tsx）监听的消息：没有标签页时用它回显 Webhook 结果。 */
export const BACKGROUND_PLATFORM_RESULT_MESSAGE = "MULTIPOST_EXTENSION_BACKGROUND_PLATFORM_RESULT";

async function resolveWebhookUrls(data: SyncData): Promise<string[]> {
  const inlineConfig = data.platforms.find((platform) => platform.name === PLATFORM_NAME)?.extraConfig as
    | WebhookConfig
    | undefined;
  const config = data.publication
    ? inlineConfig
    : inlineConfig?.urls?.length
      ? inlineConfig
      : await getExtraConfig<WebhookConfig>(PLATFORM_NAME);
  const urls: unknown[] = Array.isArray(config?.urls) ? config.urls : [];
  return urls.filter((url): url is string => typeof url === "string" && url.trim() !== "").map((url) => url.trim());
}

function getMessageBody(url: string, content: string) {
  const hostname = new URL(url).hostname;

  if (hostname === "qyapi.weixin.qq.com" || hostname === "oapi.dingtalk.com") {
    return {
      msgtype: "text",
      text: {
        content: content,
      },
    };
  }

  // 默认消息格式（飞书自定义机器人）
  return {
    msg_type: "text",
    content: {
      text: content,
    },
  };
}

async function sendMessageCheck(url: string, content: string): Promise<boolean> {
  // 后台直跑：单个 Webhook 不能无限挂住发布流程
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    const messageBody = getMessageBody(url, content);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(messageBody),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    return true;
  } catch (error) {
    console.error("Webhook request failed", error instanceof Error ? error.name : "Error");
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function reportWebhookResult(result: WebhookPublishResult): void {
  // 发布弹窗可能已关闭；发送失败不影响发布结果本身
  chrome.runtime
    .sendMessage({ type: BACKGROUND_PLATFORM_RESULT_MESSAGE, result })
    .catch((error) => console.debug("发布弹窗未接收 Webhook 结果:", error));
}

export async function DynamicWebhook(data: SyncData): Promise<void> {
  const urls = await resolveWebhookUrls(data);
  if (urls.length === 0) {
    console.warn("自定义 Webhook 未配置地址，跳过发布");
    reportWebhookResult({ platformName: PLATFORM_NAME, success: 0, total: 0, failedUrls: [] });
    return;
  }
  if (data.isAutoPublish !== true) {
    reportWebhookResult({
      platformName: PLATFORM_NAME,
      success: 0,
      total: urls.length,
      failedUrls: [],
      requiresConfirmation: true,
    });
    return;
  }

  const dynamicData = data.data as DynamicData;
  const content = dynamicData.title ? `${dynamicData.title}\n${dynamicData.content}` : dynamicData.content;

  const failedUrls: string[] = [];
  let successCount = 0;
  for (const url of urls) {
    const isValid = await sendMessageCheck(url, content);
    if (isValid) {
      successCount++;
      console.log("Webhook request completed");
    } else {
      failedUrls.push(url);
    }
  }

  reportWebhookResult({
    platformName: PLATFORM_NAME,
    success: successCount,
    total: urls.length,
    failedUrls,
  });
}
