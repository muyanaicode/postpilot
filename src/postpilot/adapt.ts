// 母稿 → 平台版本，所有投递格式从同一份平台正文生成。
import type { Variant } from "../../agent/core/adapt.ts";
import { renderMarkdown } from "./markup.ts";
export {
  type ContentMedia,
  type Issue,
  type Master,
  type Variant,
  hasPublishableContent,
  lint,
  ruleAdapt,
  sanitizeWeixinChannelShortTitle,
} from "../../agent/core/adapt.ts";

// 发布时按平台把版本合并进上游 SyncData.data（只覆盖已定义字段）
export function applyVariant<T extends object>(data: T, v?: Variant): T {
  if (!v) return data;
  const patch = Object.fromEntries(
    Object.entries({ title: v.title, content: v.content, tags: v.tags, description: v.description }).filter(
      ([k, val]) => val !== undefined && k in data,
    ),
  );
  // 上游 tags 可选，确保标签一定能下发
  if (v.tags) (patch as Record<string, unknown>).tags = v.tags;
  if (v.description !== undefined && "digest" in data) (patch as Record<string, unknown>).digest = v.description;
  if (v.content !== undefined && "htmlContent" in data) {
    Object.assign(patch, { markdownContent: v.content, htmlContent: renderMarkdown(v.content) });
  }
  if (v.description !== undefined && "video" in data) {
    (patch as Record<string, unknown>).description = v.description;
  }
  for (const key of [
    "video",
    "cover",
    "verticalCover",
    "horizontalCover",
    "scheduledPublishTime",
    "category",
    "original",
    "collectionId",
    "firstComment",
  ] as const) {
    if (v[key] !== undefined) (patch as Record<string, unknown>)[key] = v[key];
  }
  if (v.platformAssets) {
    for (const [key, value] of Object.entries(v.platformAssets)) {
      if (value !== undefined) (patch as Record<string, unknown>)[key] = value;
    }
  }
  return { ...data, ...patch };
}
