import { Storage } from "@plasmohq/storage";
import {
  CORE_ACCOUNT_KEYS,
  type ConnectedAccountRecord,
  readStoredConnectedAccountsSnapshot,
  resolveAccountKeyForPlatformName,
  sortConnectedAccounts,
} from "~postpilot/connected-accounts";
import { uiError } from "~postpilot/i18n";
import { getAlipayAccountInfo } from "./account/alipay";
import { getBilibiliAccountInfo } from "./account/bilibili";
import { getChejiahaoAccountInfo } from "./account/chejiahao";
import { getDayuAccountInfo } from "./account/dayu";
import { getDewuAccountInfo } from "./account/dewu";
import { getDouyinAccountInfo } from "./account/douyin";
import { getFacebookAccountInfo } from "./account/facebook";
import { getInstagramAccountInfo } from "./account/instagram";
import { getKuaishouAccountInfo } from "./account/kuaishou";
import { LINKEDIN_PUBLISH_URL, getLinkedinAccountInfo } from "./account/linkedin";
import { getNeteaseAccountInfo } from "./account/netease";
import { getPinduoduoAccountInfo } from "./account/pinduoduo";
import { getPlatformRiskCooldown } from "./account/probe-policy";
import { getQiEAccountInfo } from "./account/qie";
import { getRednoteAccountInfo } from "./account/rednote";
import { getSohuAccountInfo } from "./account/sohu";
import { getThreadsAccountInfo } from "./account/threads";
import { getTiktokAccountInfo } from "./account/tiktok";
import { getVivoVideoAccountInfo } from "./account/vivovideo";
import { getWeiboAccountInfo } from "./account/weibo";
import { getWeixinAccountInfo } from "./account/weixin";
import { getWeixinChannelAccountInfo } from "./account/weixinchannel";
import { getXAccountInfo } from "./account/x";
import { getYicheAccountInfo } from "./account/yiche";
import { getYidianAccountInfo } from "./account/yidian";
import { getYoutubeAccountInfo } from "./account/youtube";
import { getZhihuAccountInfo } from "./account/zhihu";
import type { AccountInfo, PlatformInfo } from "./common";

// 存储账号信息的键名
export const ACCOUNT_INFO_STORAGE_KEY = "multipost_account_info";

// 初始化 storage 实例
const storage = new Storage({
  area: "local",
});
const ACCOUNT_CHECK_TIMEOUT_MS = 30_000;

export const refreshAccountInfoMap: Record<
  string,
  {
    platformName: string;
    accountKey: string;
    homeUrl: string;
    faviconUrl: string;
    getAccountInfo: () => Promise<AccountInfo | null>;
  }
> = {
  bilibili: {
    platformName: chrome.i18n.getMessage("platformBilibili") || "哔哩哔哩",
    accountKey: "bilibili",
    homeUrl: "https://member.bilibili.com/platform/home",
    faviconUrl: "https://static.hdslb.com/images/favicon.ico",
    getAccountInfo: getBilibiliAccountInfo,
  },
  douyin: {
    platformName: chrome.i18n.getMessage("platformDouyin") || "抖音",
    accountKey: "douyin",
    homeUrl: "https://creator.douyin.com",
    faviconUrl: "https://lf1-cdn-tos.bytegoofy.com/goofy/ies/douyin_web/public/favicon.ico",
    getAccountInfo: getDouyinAccountInfo,
  },
  rednote: {
    platformName: chrome.i18n.getMessage("platformRednote") || "小红书",
    accountKey: "rednote",
    homeUrl: "https://creator.xiaohongshu.com",
    faviconUrl: "https://fe-video-qc.xhscdn.com/fe-platform/ed8fe781ce9e16c1bfac2cd962f0721edabe2e49.ico",
    getAccountInfo: getRednoteAccountInfo,
  },
  weixinchannel: {
    platformName: chrome.i18n.getMessage("platformWeixinChannel") || "微信视频号",
    accountKey: "weixinchannel",
    homeUrl: "https://channels.weixin.qq.com/platform",
    faviconUrl: "https://res.wx.qq.com/t/wx_fed/finder/helper/finder-helper-web/res/favicon-v2.ico",
    getAccountInfo: getWeixinChannelAccountInfo,
  },
  weixin: {
    platformName: chrome.i18n.getMessage("platformWeixin") || "微信公众号",
    accountKey: "weixin",
    homeUrl: "https://mp.weixin.qq.com/",
    faviconUrl: "https://res.wx.qq.com/a/wx_fed/assets/res/NTI4MWU5.ico",
    getAccountInfo: getWeixinAccountInfo,
  },
  kuaishou: {
    platformName: chrome.i18n.getMessage("platformKuaishou") || "快手",
    accountKey: "kuaishou",
    homeUrl: "https://cp.kuaishou.com/article/publish/video",
    faviconUrl: "https://static.yximgs.com/udata/pkg/fe/favicon.ico",
    getAccountInfo: getKuaishouAccountInfo,
  },
  zhihu: {
    platformName: chrome.i18n.getMessage("platformZhihu") || "知乎",
    accountKey: "zhihu",
    homeUrl: "https://www.zhihu.com/creator",
    faviconUrl: "https://static.zhihu.com/heifetz/favicon.ico",
    getAccountInfo: getZhihuAccountInfo,
  },
  weibo: {
    platformName: chrome.i18n.getMessage("platformWeibo") || "微博",
    accountKey: "weibo",
    homeUrl: "https://weibo.com/",
    faviconUrl: "https://weibo.com/favicon.ico",
    getAccountInfo: getWeiboAccountInfo,
  },
  youtube: {
    platformName: chrome.i18n.getMessage("platformYoutube") || "YouTube",
    accountKey: "youtube",
    homeUrl: "https://studio.youtube.com/",
    faviconUrl: "https://www.youtube.com/favicon.ico",
    getAccountInfo: getYoutubeAccountInfo,
  },
  x: {
    platformName: chrome.i18n.getMessage("platformX") || "X",
    accountKey: "x",
    homeUrl: "https://x.com",
    faviconUrl: "https://x.com/favicon.ico",
    getAccountInfo: getXAccountInfo,
  },
  linkedin: {
    platformName: chrome.i18n.getMessage("platformLinkedin") || "LinkedIn",
    accountKey: "linkedin",
    homeUrl: LINKEDIN_PUBLISH_URL,
    faviconUrl: "https://static.licdn.com/aero-v1/sc/h/eahiplrwoq61f4uan012ia17i",
    getAccountInfo: getLinkedinAccountInfo,
  },
  tiktok: {
    platformName: chrome.i18n.getMessage("platformTiktok") || "TikTok",
    accountKey: "tiktok",
    homeUrl: "https://www.tiktok.com",
    faviconUrl: "https://pic1.zhimg.com/80/v2-9ad49e8e52b473e4c366b69bc9653a45_1440w.png",
    getAccountInfo: getTiktokAccountInfo,
  },
  facebook: {
    platformName: chrome.i18n.getMessage("platformFacebook") || "Facebook",
    accountKey: "facebook",
    homeUrl: "https://www.facebook.com/",
    faviconUrl: "https://www.facebook.com/favicon.ico",
    getAccountInfo: getFacebookAccountInfo,
  },
  instagram: {
    platformName: chrome.i18n.getMessage("platformInstagram") || "Instagram",
    accountKey: "instagram",
    homeUrl: "https://www.instagram.com/",
    faviconUrl: "https://www.instagram.com/favicon.ico",
    getAccountInfo: getInstagramAccountInfo,
  },
  threads: {
    platformName: chrome.i18n.getMessage("platformThreads") || "Threads",
    accountKey: "threads",
    homeUrl: "https://www.threads.com/",
    faviconUrl: "https://www.threads.com/favicon.ico",
    getAccountInfo: getThreadsAccountInfo,
  },
  qie: {
    platformName: chrome.i18n.getMessage("platformQiE"),
    accountKey: "qie",
    homeUrl: "https://om.qq.com",
    faviconUrl: "https://om.qq.com/favicon.ico",
    getAccountInfo: getQiEAccountInfo,
  },
  chejiahao: {
    platformName: chrome.i18n.getMessage("platformChejiahao"),
    accountKey: "chejiahao",
    homeUrl: "https://creator.autohome.com.cn",
    faviconUrl: "https://autohome.com.cn/favicon.ico",
    getAccountInfo: getChejiahaoAccountInfo,
  },
  dewu: {
    platformName: chrome.i18n.getMessage("platformDewu"),
    accountKey: "dewu",
    homeUrl: "https://creator.dewu.com",
    faviconUrl: "https://img.dewu.com/favicon.ico",
    getAccountInfo: getDewuAccountInfo,
  },
  yiche: {
    platformName: chrome.i18n.getMessage("platformYiche"),
    accountKey: "yiche",
    homeUrl: "https://mp.yiche.com/",
    faviconUrl: "https://www.yiche.com/favicon.ico",
    getAccountInfo: getYicheAccountInfo,
  },
  sohu: {
    platformName: chrome.i18n.getMessage("platformSohu"),
    accountKey: "sohu",
    homeUrl: "https://mp.sohu.com",
    faviconUrl: "https://www.sohu.com/favicon.ico",
    getAccountInfo: getSohuAccountInfo,
  },
  netease: {
    platformName: chrome.i18n.getMessage("platformNetease"),
    accountKey: "netease",
    homeUrl: "https://dy.163.com",
    faviconUrl: "https://www.163.com/favicon.ico",
    getAccountInfo: getNeteaseAccountInfo,
  },
  dayu: {
    platformName: chrome.i18n.getMessage("platformDayu"),
    accountKey: "dayu",
    homeUrl: "https://mp.dayu.com",
    faviconUrl: "https://www.dayu.com/favicon.ico",
    getAccountInfo: getDayuAccountInfo,
  },
  alipay: {
    platformName: chrome.i18n.getMessage("platformAlipay"),
    accountKey: "alipay",
    homeUrl: "https://b.alipay.com",
    faviconUrl: "https://www.alipay.com/favicon.ico",
    getAccountInfo: getAlipayAccountInfo,
  },
  yidian: {
    platformName: chrome.i18n.getMessage("platformYidian"),
    accountKey: "yidian",
    homeUrl: "https://yidian.com",
    faviconUrl: "https://www.yidian.com/favicon.ico",
    getAccountInfo: getYidianAccountInfo,
  },
  pinduoduo: {
    platformName: chrome.i18n.getMessage("platformPinduoduo"),
    accountKey: "pinduoduo",
    homeUrl: "https://pinduoduo.com",
    faviconUrl: "https://www.pinduoduo.com/favicon.ico",
    getAccountInfo: getPinduoduoAccountInfo,
  },
  vivovideo: {
    platformName: chrome.i18n.getMessage("platformVivoVideo"),
    accountKey: "vivovideo",
    homeUrl: "https://video.vivo.com.cn",
    faviconUrl: "https://www.vivo.com.cn/favicon.ico",
    getAccountInfo: getVivoVideoAccountInfo,
  },
};

/**
 * 获取指定平台账号的最新信息
 * @param accountKey 账号标识符
 * @returns 返回账号信息
 */
export async function refreshAccountInfo(accountKey: string): Promise<AccountInfo | null> {
  if (!Object.prototype.hasOwnProperty.call(refreshAccountInfoMap, accountKey)) return null;
  return navigator.locks.request(`postpilot.account-probe.${accountKey}`, async () => {
    let timer: ReturnType<typeof setTimeout>;
    try {
      const accountInfo = await Promise.race([
        refreshAccountInfoMap[accountKey].getAccountInfo(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(uiError("wsAccountCheckUnavailable")), ACCOUNT_CHECK_TIMEOUT_MS);
        }),
      ]);
      if (!accountInfo) {
        await removeAccountInfo(accountKey);
        return null;
      }
      if (!accountInfo.accountId || !accountInfo.username) throw uiError("wsAccountNotConfirmed");
      await saveAccountInfo(accountKey, accountInfo);
      return accountInfo;
    } finally {
      clearTimeout(timer);
    }
  });
}

/**
 * 保存账号信息到storage
 * @param accountKey 账号标识符
 * @param accountInfo 账号信息
 */
async function saveAccountInfo(accountKey: string, accountInfo: AccountInfo): Promise<void> {
  await navigator.locks.request("postpilot.accounts", async () => {
    const accountInfoMap: Record<string, AccountInfo> = (await storage.get(ACCOUNT_INFO_STORAGE_KEY)) || {};
    await storage.set(ACCOUNT_INFO_STORAGE_KEY, { ...accountInfoMap, [accountKey]: accountInfo });
  });
}

/**
 * 获取指定平台的账号信息，优先从storage获取
 * @param accountKey 账号标识符
 * @param forceRefresh 是否强制刷新
 * @returns 账号信息
 */
export async function getAccountInfo(accountKey: string, forceRefresh = false): Promise<AccountInfo | null> {
  if (forceRefresh) {
    return refreshAccountInfo(accountKey);
  }

  // 从storage中获取
  const accountInfoMap: Record<string, AccountInfo> = (await storage.get(ACCOUNT_INFO_STORAGE_KEY)) || {};

  if (Object.prototype.hasOwnProperty.call(accountInfoMap, accountKey)) {
    return accountInfoMap[accountKey];
  }

  // storage中没有，刷新获取
  return refreshAccountInfo(accountKey);
}

/**
 * 获取所有已保存的账号信息
 * @returns 账号信息映射表
 */
export async function getAllAccountInfo(): Promise<Record<string, AccountInfo>> {
  return (await storage.get(ACCOUNT_INFO_STORAGE_KEY)) || {};
}

/**
 * 从storage中移除指定账号信息
 * @param accountKey 账号标识符
 */
export async function removeAccountInfo(accountKey: string): Promise<void> {
  await navigator.locks.request("postpilot.accounts", async () => {
    const accountInfoMap: Record<string, AccountInfo> = (await storage.get(ACCOUNT_INFO_STORAGE_KEY)) || {};
    if (Object.prototype.hasOwnProperty.call(accountInfoMap, accountKey)) {
      delete accountInfoMap[accountKey];
      await storage.set(ACCOUNT_INFO_STORAGE_KEY, accountInfoMap);
    }
  });
}

export interface RefreshResult {
  accounts: Record<string, AccountInfo>;
  errors: Record<string, string>;
  unconfirmed: string[];
  indeterminate: string[];
}

const MAX_CONCURRENT_PROBES = 3;
const PROBE_STAGGER_MS = 250;

async function refreshAccountKeyList(keys: readonly string[]): Promise<RefreshResult> {
  const results: Record<string, AccountInfo> = {};
  const errors: Record<string, string> = {};
  const unconfirmed: string[] = [];
  const indeterminate: string[] = [];
  const queue = keys.filter((k) => Boolean(k) && Object.prototype.hasOwnProperty.call(refreshAccountInfoMap, k));
  let cursor = 0;

  const runWorker = async () => {
    while (cursor < queue.length) {
      const idx = cursor;
      cursor += 1;
      const accountKey = queue[idx];
      if (!accountKey) continue;
      if (idx > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, PROBE_STAGGER_MS));
      }
      const cooldown = await getPlatformRiskCooldown(accountKey);
      if (cooldown.active) {
        indeterminate.push(accountKey);
        errors[accountKey] = chrome.i18n.getMessage("wsAccountCheckUnavailable");
        continue;
      }
      try {
        const accountInfo = await refreshAccountInfo(accountKey);
        if (accountInfo) {
          results[accountKey] = accountInfo;
        } else {
          unconfirmed.push(accountKey);
          errors[accountKey] = chrome.i18n.getMessage("wsAccountNotConfirmed");
        }
      } catch (error) {
        console.error("PostPilot account check unavailable", accountKey, error instanceof Error ? error.name : "Error");
        indeterminate.push(accountKey);
        errors[accountKey] = chrome.i18n.getMessage("wsAccountCheckUnavailable");
      }
    }
  };

  const workerCount = Math.min(MAX_CONCURRENT_PROBES, queue.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return {
    accounts: results,
    errors,
    unconfirmed,
    indeterminate,
  };
}

/**
 * 仅探测 15 个核心创作者平台的实时登录态（2–4s 快速返回，避免长尾渠道阻塞）
 */
export async function refreshCoreAccountInfos(): Promise<RefreshResult> {
  return refreshAccountKeyList(CORE_ACCOUNT_KEYS);
}

/**
 * 刷新所有平台的账号信息
 * @returns 所有账号信息的映射表和错误信息
 */
export async function refreshAllAccountInfo(): Promise<RefreshResult> {
  return refreshAccountKeyList(Object.keys(refreshAccountInfoMap));
}

function recordToLegacyAccountInfo(record: ConnectedAccountRecord): AccountInfo {
  return {
    provider: record.accountKey,
    accountId: record.providerAccountId,
    username: record.username,
    description: record.description,
    profileUrl: record.profileUrl,
    avatarUrl: record.avatarUrl,
    followerCount: record.followerCount,
    extraData: {
      connectedAccountId: record.id,
      profileId: record.profileId,
      profileLabel: record.profileLabel,
      source: record.source,
      state: record.state,
    },
  };
}

async function readConnectedAccountGroups(): Promise<Map<string, ConnectedAccountRecord[]>> {
  const raw = await readStoredConnectedAccountsSnapshot();
  const byKey = new Map<string, ConnectedAccountRecord[]>();
  const records = Array.isArray(raw?.records) ? raw.records : [];
  for (const record of records) {
    if (!record?.accountKey || !record?.username) continue;
    const key = resolveAccountKeyForPlatformName(record.accountKey);
    const list = byKey.get(key) ?? [];
    list.push(record);
    byKey.set(key, list);
  }
  for (const [key, list] of byKey.entries()) {
    byKey.set(key, sortConnectedAccounts(list));
  }
  return byKey;
}

export async function getAccountInfoFromPlatformInfos(platformInfos: PlatformInfo[]): Promise<PlatformInfo[]> {
  const [accountInfoMap, connectedByKey] = await Promise.all([
    storage.get<Record<string, AccountInfo>>(ACCOUNT_INFO_STORAGE_KEY).then((v) => v || {}),
    readConnectedAccountGroups(),
  ]);

  return platformInfos.map((platformInfo) => {
    const key = resolveAccountKeyForPlatformName(platformInfo.accountKey);
    const connectedAccounts = connectedByKey.get(key) ?? [];
    const primaryConnected = connectedAccounts.find((a) => a.state === "connected") ?? connectedAccounts[0];
    return {
      ...platformInfo,
      accountInfo: primaryConnected
        ? recordToLegacyAccountInfo(primaryConnected)
        : accountInfoMap[platformInfo.accountKey],
      connectedAccounts,
    };
  });
}

export async function getAccountInfoFromPlatformInfo(platformInfo: PlatformInfo): Promise<PlatformInfo> {
  const [result] = await getAccountInfoFromPlatformInfos([platformInfo]);
  return result ?? platformInfo;
}
