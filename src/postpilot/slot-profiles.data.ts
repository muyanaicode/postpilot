// slot-profiles.data — 声明式「槽位配置」的类型与内置默认（纯数据，无副作用）。
// 适配 = 数据不是代码：平台改版时由后端远程下发新 profile 热更，不必发扩展新版。
// 内置默认仅作远端不可达/首次安装的兜底。

export interface SlotRule {
  key: string;
  name: string; // 槽位名称（首图封面 / 正文配图 / 笔记首图…）
  ratio?: string; // 目标比例，如 "2.35:1"
  outSize?: string; // 目标输出尺寸，如 "900x383"
  /** 优先的 file input 选择器（实测钩子；找不到再走多级启发式） */
  fileInputSelectors?: string[];
  /** 上传框/容器选择器（用于把按钮注入到正确位置） */
  containerSelectors?: string[];
  /** 页面「建议尺寸/推荐比例」文本正则（用于第 5 级匹配与比例推断） */
  suggestedSizeRegex?: string;
  /** 可见文案/占位提示（第 2 级匹配） */
  labelHints?: string[];
  /** aria-label / placeholder / title 提示（第 3 级匹配） */
  ariaHints?: string[];
  /** 上传框几何比例容差（第 4 级匹配，默认 0.08） */
  boxRatioTolerance?: number;
}

export interface PlatformProfile {
  id: string;
  platform: string; // 后端规范平台名（微信公众号/小红书/知乎/微信视频号）
  name: string; // 展示名
  hosts: string[]; // 域名（含子域匹配）
  urlIncludes?: string[];
  slots: SlotRule[];
  contextHints?: {
    titleSelectors?: string[];
    bodySelectors?: string[];
  };
  /** 平台 ToS / 自动化风险提示（展示给用户，不影响运行） */
  risk?: string;
}

export interface ProfileBundle {
  version: string;
  updatedAt: string;
  profiles: PlatformProfile[];
}

const COMMON_TITLE = [
  "#title",
  "textarea[placeholder*='标题']",
  "input[placeholder*='标题']",
  ".title input",
  ".title textarea",
  "h1",
  "[data-testid*='title']",
];
const COMMON_BODY = [".ProseMirror", "#ueditor_0", "[contenteditable='true']", "textarea"];

export const DEFAULT_PROFILES: ProfileBundle = {
  version: "builtin-1",
  updatedAt: "2026-11-06",
  profiles: [
    {
      id: "wechat_mp",
      platform: "微信公众号",
      name: "微信公众号",
      hosts: ["mp.weixin.qq.com"],
      urlIncludes: ["/cgi-bin/appmsg", "/misc/appmsg", "appmsg"],
      risk: "公众号后台为官方创作工具；本功能仅在你点击时调用，不自动提交发布，需遵守微信公众平台运营规范。",
      contextHints: { titleSelectors: COMMON_TITLE, bodySelectors: COMMON_BODY },
      slots: [
        {
          key: "cover_primary",
          name: "首图封面",
          ratio: "2.35:1",
          outSize: "900x383",
          // 实测：公众号封面与正文共用同一个隐藏 input[name=file]；拦截它即通用
          fileInputSelectors: ['input[type="file"][name="file"]', 'input[type="file"][accept*="image"]'],
          containerSelectors: [".setting-group__cover_primary", ".setting-group__cover", ".js_img_from_local"],
          suggestedSizeRegex: "900\\s*[×x*]\\s*383|2\\.35\\s*[:：]\\s*1",
          labelHints: ["拖拽或选择封面", "封面", "首图", "建议尺寸", "2.35"],
          ariaHints: ["封面", "cover"],
        },
        {
          key: "body_image",
          name: "正文配图",
          ratio: "free",
          outSize: "1080x810",
          containerSelectors: [".appmsg_editor", ".appmsg_edit_box", ".ProseMirror"],
          labelHints: ["正文", "配图", "插入图片", "图片", "上传图片"],
          ariaHints: ["图片", "image", "配图"],
        },
      ],
    },
    {
      id: "xiaohongshu_creator",
      platform: "小红书",
      name: "小红书",
      hosts: ["creator.xiaohongshu.com", "www.xiaohongshu.com"],
      urlIncludes: ["/publish", "/creator", "/note"],
      risk: "小红书创作中心为官方工具；本功能只在你点击时调用生成并回填，不自动发布，需遵守小红书社区规范。",
      contextHints: { titleSelectors: COMMON_TITLE, bodySelectors: COMMON_BODY },
      slots: [
        {
          key: "note_vertical",
          name: "笔记首图",
          ratio: "3:4",
          outSize: "1080x1440",
          suggestedSizeRegex: "1080\\s*[×x*]\\s*1440|3\\s*[:：]\\s*4",
          labelHints: ["上传图文", "上传图片", "首图", "3:4", "图片"],
          ariaHints: ["上传图片", "图片", "image", "cover"],
        },
      ],
    },
    {
      id: "zhihu",
      platform: "知乎",
      name: "知乎",
      hosts: ["www.zhihu.com", "zhuanlan.zhihu.com"],
      urlIncludes: ["/write", "/p/", "/edit"],
      risk: "知乎创作工具；仅点击时调用并回填，不自动发布，需遵守知乎规范。",
      contextHints: { titleSelectors: COMMON_TITLE, bodySelectors: COMMON_BODY },
      slots: [
        {
          key: "article_cover",
          name: "文章封面",
          ratio: "2.46:1",
          outSize: "690x280",
          suggestedSizeRegex: "690\\s*[×x*]\\s*280",
          labelHints: ["封面", "文章封面", "上传封面"],
          ariaHints: ["封面", "cover"],
        },
        {
          key: "answer_image",
          name: "正文配图",
          ratio: "16:9",
          outSize: "1080x608",
          labelHints: ["图片", "插入图片", "配图"],
          ariaHints: ["图片", "image"],
        },
      ],
    },
    {
      id: "wechat_channels",
      platform: "微信视频号",
      name: "微信视频号",
      hosts: ["channels.weixin.qq.com"],
      urlIncludes: ["/platform", "/post", "/create"],
      risk: "视频号助手为官方工具；仅点击时调用并回填封面，不自动发布，需遵守视频号规范。",
      contextHints: { titleSelectors: COMMON_TITLE, bodySelectors: COMMON_BODY },
      slots: [
        {
          key: "video_cover_vertical",
          name: "竖版封面",
          ratio: "6:7",
          outSize: "1080x1260",
          suggestedSizeRegex: "1080\\s*[×x*]\\s*1260|6\\s*[:：]\\s*7",
          labelHints: ["竖版封面", "封面", "上传封面"],
          ariaHints: ["封面", "cover"],
        },
        {
          key: "video_cover_horizontal",
          name: "横版封面",
          ratio: "16:9",
          outSize: "1080x608",
          labelHints: ["横版封面", "封面"],
          ariaHints: ["封面", "cover"],
        },
      ],
    },
  ],
};

/** 按域名选平台（含子域匹配 + urlIncludes 过滤）。 */
export function pickProfile(bundle: ProfileBundle, url: string): PlatformProfile | null {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  for (const p of bundle.profiles || []) {
    const hostHit = (p.hosts || []).some((h) => host === h || host.endsWith(`.${h}`));
    if (!hostHit) continue;
    if (p.urlIncludes?.length) {
      const path = (() => {
        try {
          return new URL(url).pathname + new URL(url).search;
        } catch {
          return url;
        }
      })();
      if (!p.urlIncludes.some((s) => path.includes(s))) continue;
    }
    return p;
  }
  return null;
}
