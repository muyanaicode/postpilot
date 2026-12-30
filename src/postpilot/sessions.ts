// 定时复用浏览器账号检查；请求/解析失败不等于退出登录，也不保证会话续期。
import { Storage } from "@plasmohq/storage";
import { getAllAccountInfo, refreshAllAccountInfo } from "~sync/account";

const ALARM = "postpilot.sessions";
const PERIOD_MIN = 6 * 60; // ponytail: 固定 6 小时；平台会话更短时再按平台配置
export const SESSIONS_KEY = "postpilot.sessions";
const storage = new Storage({ area: "local" });
let sessionAlarmBound = false;
let sessionCheckInFlight: Promise<SessionStatus> | null = null;

export interface SessionStatus {
  checkedAt: number;
  lost: string[]; // 缓存中有过账号、本轮未能再次确认；不等于已证明退出登录。
  unavailable?: string[];
}

export async function checkSessions(): Promise<SessionStatus> {
  if (sessionCheckInFlight) return sessionCheckInFlight;
  sessionCheckInFlight = (async () => {
    const before = Object.keys((await getAllAccountInfo()) ?? {});
    const { errors, unconfirmed } = await refreshAllAccountInfo();
    const status = {
      checkedAt: Date.now(),
      lost: before.filter((key) => unconfirmed.includes(key)),
      unavailable: before.filter((key) => key in errors && !unconfirmed.includes(key)),
    };
    await storage.set(SESSIONS_KEY, status);
    await chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
    const count = status.lost.length + status.unavailable.length;
    await chrome.action.setBadgeText({ text: count ? String(count) : "" });
    await chrome.action.setTitle({
      title: count ? chrome.i18n.getMessage("wsSessionAccountsReview", [String(count)]) : "PostPilot",
    });
    return status;
  })().finally(() => {
    sessionCheckInFlight = null;
  });
  return sessionCheckInFlight;
}

export async function startSessionKeeper(): Promise<void> {
  if (!sessionAlarmBound) {
    sessionAlarmBound = true;
    chrome.alarms.onAlarm.addListener((a) => {
      if (a.name === ALARM) void checkSessions().catch((e) => console.error("session check failed", e));
    });
  }
  const existing = await chrome.alarms.get(ALARM);
  if (!existing) {
    chrome.alarms.create(ALARM, { periodInMinutes: PERIOD_MIN, delayInMinutes: PERIOD_MIN });
  }
}
