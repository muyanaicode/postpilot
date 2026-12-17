// Auto-publish is a per-platform capability, not a global switch.
//
// A platform may only be listed as "verified" after a real end-to-end publish
// where the adapter returned an explicit platform success signal (or a human
// verified the platform state immediately afterwards). Everything else is
// fill-only: the adapter may fill and upload, but the injected runtime forces
// `isAutoPublish` to false and the target is recorded as needing review.
//
// Keep this list honest. Adding a platform here without evidence is worse than
// leaving it fill-only, because the UI then promises an unverified action.
export type AutoPublishStatus = "verified" | "unverified";

export interface AutoPublishCapability {
  label: string;
  status: AutoPublishStatus;
  verifiedAt?: string;
  evidence?: string;
  // Fill-only acceptance is separate from auto-publish acceptance. A platform
  // can have a working composer/fill path without an auto-publish success
  // signal, so the UI must not conflate the two.
  fillStatus?: "verified";
  fillVerifiedAt?: string;
  fillEvidence?: string;
  loginRequired?: boolean;
  note?: string;
}

export const AUTO_PUBLISH_CAPABILITIES: Record<string, AutoPublishCapability> = {
  // Real test: 26 MB landscape video, single target, X toast "你的帖子已发送"
  // and navigation back to /home. Post was deleted after verification.
  VIDEO_X: {
    label: "X（视频）",
    status: "verified",
    verifiedAt: "2026-10-27",
    evidence: "X post observed, then deleted",
    note: "Same DynamicX adapter; video path exercised end to end.",
  },
  DYNAMIC_X: {
    label: "X（动态）",
    status: "verified",
    verifiedAt: "2026-10-27",
    evidence: "Text-only mixed delivery observed, then deleted",
    note: "X auto-published while an unverified target was downgraded in the same delivery.",
  },

  // Top domestic/global targets: intentionally fill-only until each has a
  // recorded end-to-end run. Do not promote these from code presence alone.
  DYNAMIC_WEIBO: {
    label: "微博",
    status: "unverified",
    loginRequired: true,
    note: "No recorded end-to-end auto-publish run.",
  },
  DYNAMIC_ZHIHU: {
    label: "知乎",
    status: "unverified",
    loginRequired: true,
    note: "No recorded end-to-end auto-publish run.",
  },
  DYNAMIC_REDNOTE: {
    label: "小红书",
    status: "unverified",
    note: "No recorded end-to-end auto-publish run.",
  },
  DYNAMIC_DOUYIN: {
    label: "抖音",
    status: "unverified",
    note: "No recorded end-to-end auto-publish run.",
  },
  DYNAMIC_BILIBILI: {
    label: "B站",
    status: "unverified",
    note: "No recorded end-to-end auto-publish run.",
  },
  DYNAMIC_LINKEDIN: {
    label: "LinkedIn",
    status: "unverified",
    loginRequired: true,
    note: "No recorded end-to-end auto-publish run.",
  },
  DYNAMIC_WEIXIN: {
    label: "微信公众号",
    status: "unverified",
    loginRequired: true,
    note: "No recorded end-to-end auto-publish run.",
  },
  DYNAMIC_WEIXINCHANNEL: {
    label: "视频号",
    status: "unverified",
    note: "No recorded end-to-end auto-publish run.",
  },
  VIDEO_YOUTUBE: {
    label: "YouTube",
    status: "unverified",
    fillStatus: "verified",
    fillVerifiedAt: "2026-10-27",
    fillEvidence: "Fill-only delivery recorded; bilingual Studio stepper and native SCHEDULE radio wired.",
    note: "Supports native YouTube Studio scheduling; promote to verified after live Google creator publish run.",
  },
  VIDEO_DOUYIN: {
    label: "抖音视频",
    status: "verified",
    verifiedAt: "2026-12-16",
    evidence: "16/16 scheduled video deliveries verified in creator.douyin.com/creator-micro/content/manage",
    fillStatus: "verified",
    fillVerifiedAt: "2026-12-16",
    fillEvidence: "Video, covers, title, description, tags, and native schedule verified end to end.",
  },
  VIDEO_REDNOTE: {
    label: "小红书视频",
    status: "verified",
    verifiedAt: "2026-12-16",
    evidence: "16/16 scheduled video deliveries verified in creator.xiaohongshu.com/new/note-manager",
    fillStatus: "verified",
    fillVerifiedAt: "2026-12-16",
    fillEvidence: "Video, cover, closed shadow-root publish button, and native schedule verified end to end.",
  },
  VIDEO_BILIBILI: {
    label: "B站视频",
    status: "verified",
    verifiedAt: "2026-12-16",
    evidence: "Scheduled video deliveries verified in member.bilibili.com/platform/upload-manager/article",
    fillStatus: "verified",
    fillVerifiedAt: "2026-12-16",
    fillEvidence: "Video, 16:9/4:3 synced cover, partition, tags, and native schedule verified end to end.",
  },
  VIDEO_WEIXINCHANNEL: {
    label: "视频号视频",
    status: "verified",
    verifiedAt: "2026-12-16",
    evidence: "Scheduled video deliveries verified in channels.weixin.qq.com/platform/post/list",
    fillStatus: "verified",
    fillVerifiedAt: "2026-12-16",
    fillEvidence: "Wujie shadow-root video upload, cover, short title, and native schedule verified end to end.",
  },
  VIDEO_KUAISHOU: {
    label: "快手视频",
    status: "verified",
    verifiedAt: "2026-12-16",
    evidence: "Scheduled video deliveries verified in cp.kuaishou.com/article/manage/video",
    fillStatus: "verified",
    fillVerifiedAt: "2026-12-16",
    fillEvidence: "Video, cover, copy, tags, and native schedule verified end to end.",
  },
  VIDEO_ZHIHU: {
    label: "知乎视频",
    status: "unverified",
    fillStatus: "verified",
    fillVerifiedAt: "2026-12-16",
    fillEvidence: "Video uploaded, metadata/cover filled, and draft saved via PostPilot Local Bridge.",
    note: "No native future schedule in studio; PostPilot 24/7 Autonomous Scheduler waits until due time for live publish.",
  },
  VIDEO_WEIBO: {
    label: "微博视频",
    status: "unverified",
    fillStatus: "verified",
    fillVerifiedAt: "2026-12-16",
    fillEvidence: "Video uploaded, metadata/cover filled, and draft saved via PostPilot Local Bridge.",
    note: "No native future schedule in studio; PostPilot 24/7 Autonomous Scheduler waits until due time for live publish.",
  },
  ARTICLE_WEIXIN: {
    label: "微信公众号文章",
    status: "unverified",
    fillStatus: "verified",
    fillVerifiedAt: "2026-12-16",
    fillEvidence: "Browser draft fill verified; certified accounts unlock zero-QR official API auto-publish.",
    note: "Configure AppID + AppSecret for L3 Official API draft/add + freepublish/submit (certified accounts); personal accounts fall back to browser draft.",
  },
};

export type AutomationTierId = "L3_CLOUD_API" | "L2_BROWSER_AUTONOMOUS" | "L1_HUMAN_BOUNDARY";

export interface ChannelAutomationContract {
  tier: AutomationTierId;
  schedulingMode: "official_api" | "native_schedule" | "due_time_direct" | "draft_only";
  humanGate: string;
}

export const CHANNEL_AUTOMATION_TIERS: Record<string, ChannelAutomationContract> = {
  ARTICLE_WEIXIN: {
    tier: "L3_CLOUD_API",
    schedulingMode: "official_api",
    humanGate: "已认证公众号免扫码直发（仅需首次配白名单 IP）；个人号受微信 48001 限制自动降级到草稿箱由人工扫码确认。",
  },
  VIDEO_DOUYIN: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "native_schedule",
    humanGate: "登录态有效时 100% 后台定时排期；仅登录失效或触发风控滑块时自动暂停等待恢复。",
  },
  VIDEO_REDNOTE: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "native_schedule",
    humanGate: "登录态有效时 100% 后台定时排期；仅登录失效或触发风控验证时自动暂停等待恢复。",
  },
  VIDEO_BILIBILI: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "native_schedule",
    humanGate: "自动遵守 B站最多 7 个定时槽位上限，满槽后 24/7 自主调度器自动排队等待槽位释放续传。",
  },
  VIDEO_WEIXINCHANNEL: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "native_schedule",
    humanGate: "登录态有效时 100% 后台定时排期；视频号登录过期需人工扫码恢复后一键续跑。",
  },
  VIDEO_KUAISHOU: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "native_schedule",
    humanGate: "自动遵守快手滚动 24 小时限额，达上限或上传超时后由 24/7 自主调度器自动延时重试。",
  },
  VIDEO_YOUTUBE: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "native_schedule",
    humanGate: "YouTube Studio 双语原生排期；仅 Google 登录失效或二次验证时需人工处理。",
  },
  VIDEO_X: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "due_time_direct",
    humanGate: "已验证自动发布；登录态有效时到点直发。",
  },
  DYNAMIC_X: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "due_time_direct",
    humanGate: "已验证自动发布；登录态有效时到点直发。",
  },
  VIDEO_ZHIHU: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "due_time_direct",
    humanGate: "平台无原生未来定时，由 24/7 自主调度器守候到点自动投递；未登录时暂停等待恢复。",
  },
  VIDEO_WEIBO: {
    tier: "L2_BROWSER_AUTONOMOUS",
    schedulingMode: "due_time_direct",
    humanGate: "平台无原生未来定时，由 24/7 自主调度器守候到点自动投递；未登录时暂停等待恢复。",
  },
};

export function getChannelAutomationContract(platform: string): ChannelAutomationContract {
  return (
    CHANNEL_AUTOMATION_TIERS[platform] ?? {
      tier: "L1_HUMAN_BOUNDARY",
      schedulingMode: "draft_only",
      humanGate: "默认草稿优先自动填充并打开创作者页面，由人工核对后点击发布。",
    }
  );
}

export function autoPublishCapability(platform: string): AutoPublishCapability {
  return (
    AUTO_PUBLISH_CAPABILITIES[platform] ?? {
      label: platform,
      status: "unverified",
      note: "No capability record; auto-publish is disabled by default.",
    }
  );
}

export function isAutoPublishVerified(platform: string): boolean {
  return autoPublishCapability(platform).status === "verified";
}

export function verifiedAutoPublishPlatforms(platforms: string[]): string[] {
  return platforms.filter(isAutoPublishVerified);
}

export function unverifiedAutoPublishPlatforms(platforms: string[]): string[] {
  return platforms.filter((platform) => !isAutoPublishVerified(platform));
}
