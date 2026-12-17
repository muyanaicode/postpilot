import { Storage } from "@plasmohq/storage";
import type { PlatformInfo } from "./common";

// 存储额外配置信息的键名
export const EXTRA_CONFIG_STORAGE_KEY = "multipost_extra_config";

// 初始化 storage 实例
const storage = new Storage({
  area: "local",
});

/**
 * 保存平台额外配置到storage
 * @param platformKey 平台标识符
 * @param extraConfig 额外配置信息
 */
export async function saveExtraConfig<T>(platformKey: string, extraConfig: T): Promise<void> {
  await navigator.locks.request("postpilot.extra-config", async () => {
    const extraConfigMap: Record<string, unknown> = (await storage.get(EXTRA_CONFIG_STORAGE_KEY)) || {};
    await storage.set(EXTRA_CONFIG_STORAGE_KEY, { ...extraConfigMap, [platformKey]: extraConfig });
  });
}

/**
 * 获取指定平台的额外配置信息
 * @param platformKey 平台标识符
 * @returns 额外配置信息
 */
export async function getExtraConfig<T>(platformKey: string): Promise<T | null> {
  // 从storage中获取
  const extraConfigMap: Record<string, unknown> = (await storage.get(EXTRA_CONFIG_STORAGE_KEY)) || {};

  return (extraConfigMap[platformKey] as T) || null;
}

/**
 * 获取所有已保存的额外配置信息
 * @returns 额外配置信息映射表
 */
export async function getAllExtraConfig(): Promise<Record<string, unknown>> {
  return (await storage.get(EXTRA_CONFIG_STORAGE_KEY)) || {};
}

/**
 * 从storage中移除指定平台的额外配置信息
 * @param platformKey 平台标识符
 */
export async function removeExtraConfig(platformKey: string): Promise<void> {
  await navigator.locks.request("postpilot.extra-config", async () => {
    const extraConfigMap: Record<string, unknown> = (await storage.get(EXTRA_CONFIG_STORAGE_KEY)) || {};
    if (Object.prototype.hasOwnProperty.call(extraConfigMap, platformKey)) {
      delete extraConfigMap[platformKey];
      await storage.set(EXTRA_CONFIG_STORAGE_KEY, extraConfigMap);
    }
  });
}

export async function getExtraConfigFromPlatformInfos(platformInfos: PlatformInfo[]): Promise<PlatformInfo[]> {
  const extraConfigMap: Record<string, unknown> = (await storage.get(EXTRA_CONFIG_STORAGE_KEY)) || {};

  return platformInfos.map((platformInfo) => ({ ...platformInfo, extraConfig: extraConfigMap[platformInfo.name] }));
}

export async function getExtraConfigFromPlatformInfo(platformInfo: PlatformInfo): Promise<PlatformInfo> {
  const extraConfigMap: Record<string, unknown> = (await storage.get(EXTRA_CONFIG_STORAGE_KEY)) || {};
  return { ...platformInfo, extraConfig: extraConfigMap[platformInfo.name] };
}
