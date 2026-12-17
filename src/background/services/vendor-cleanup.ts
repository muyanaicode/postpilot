/*
 * PostPilot：清理上游 MultiPost 在线服务在本机留下的数据。
 *
 * 上游扩展会写入云端账号关联键（apiKey / extensionClientId），并把 multipost.app
 * 默认写进「可信任域名」列表 —— 那意味着上游站点可以在用户不知情的情况下调用
 * 本扩展的发布接口。本分支不依赖任何在线服务，因此：
 *   - 删除账号关联键；
 *   - 把 multipost.app（精确域 / 通配符 / 任意子域 / URL 形态）从信任列表中剔除；
 *   - 保留用户自己添加的其他信任域，以及 AI 等其它本地设置。
 *
 * 幂等：安装、升级以及 Service Worker 每次启动都会调用 ensureLegacyVendorCleanup()，
 * 首次调用后的 Promise 会被复用，避免与信任域初始化/授权检查并发竞争。
 */
import { Storage } from "@plasmohq/storage";

const storage = new Storage({ area: "local" });

export const TRUSTED_DOMAINS_STORAGE_KEY = "trustedDomains";

// 上游在线服务写入的账号关联键：本分支不再有账号体系，直接清除
const LEGACY_VENDOR_KEYS = ["apiKey", "extensionClientId"];

const VENDOR_ROOT_DOMAIN = "multipost.app";

interface TrustedDomainEntry {
  id?: string;
  domain?: string;
}

/**
 * 把用户输入/历史数据里的域名归一化成主机名：
 * `*.multipost.app`、`https://docs.multipost.app/dashboard`、`multipost.app:443` → 主机名。
 */
function normalizeHostname(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\*+\./, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/^\/+/, "")
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, "")
    .replace(/^\.+/, "")
    .replace(/\.+$/, "");
}

/** 是否为上游 multipost.app（含任意子域、通配符、URL 形态）。 */
export function isVendorDomain(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const hostname = normalizeHostname(value);
  if (!hostname) return false;
  return hostname === VENDOR_ROOT_DOMAIN || hostname.endsWith(`.${VENDOR_ROOT_DOMAIN}`);
}

function domainOf(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (typeof entry === "object" && entry !== null) return (entry as TrustedDomainEntry).domain;
  return undefined;
}

/**
 * 执行一次迁移（不缓存）：安装/升级迁移逻辑的唯一实现，
 * 也便于用合成 storage 做升级冒烟验证。
 */
export async function migrateLegacyVendorData(): Promise<void> {
  await Promise.all(LEGACY_VENDOR_KEYS.map((key) => storage.remove(key)));

  const trustedDomains = await storage.get<TrustedDomainEntry[]>(TRUSTED_DOMAINS_STORAGE_KEY);
  if (!Array.isArray(trustedDomains)) {
    // 没有历史数据：显式写入空列表，绝不默认信任任何外部网站
    await storage.set(TRUSTED_DOMAINS_STORAGE_KEY, []);
    return;
  }

  const filtered = trustedDomains.filter((entry) => !isVendorDomain(domainOf(entry)));
  if (filtered.length !== trustedDomains.length) {
    await storage.set(TRUSTED_DOMAINS_STORAGE_KEY, filtered);
  }
}

let cleanupPromise: Promise<void> | null = null;

/**
 * 执行（或复用正在执行的）上游遗留数据清理。
 * 失败时释放缓存并拒绝 Promise，让授权检查保持拒绝状态。
 */
export function ensureLegacyVendorCleanup(): Promise<void> {
  if (!cleanupPromise) {
    cleanupPromise = migrateLegacyVendorData().catch((error) => {
      cleanupPromise = null;
      throw error;
    });
  }
  return cleanupPromise;
}
