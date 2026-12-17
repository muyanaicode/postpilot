// PostPilot v1.0 — Per-Platform Adaptation, Lint & Anti-Rate-Limit Staggered Scheduler.
import type { PlatformDomRecipe } from "../recipes/types";
import type { ChannelOverride } from "./storage";

export interface AdaptedVariant {
  platformId: string;
  title: string;
  content: string;
  tags: string[];
  scheduledAt?: string;
  issues: Array<{ level: "error" | "warn"; message: string }>;
}

export function adaptForPlatform(
  master: { title: string; content: string; tags: string[] },
  recipe: PlatformDomRecipe,
  override?: ChannelOverride,
  scheduledAt?: string,
): AdaptedVariant {
  const rawTitle = (override?.title ?? master.title).trim();
  const rawContent = (override?.content ?? master.content).trim();
  const rawTags = (override?.tags ?? master.tags).map((t) => t.replace(/^#/, "").trim()).filter(Boolean);

  const title = recipe.limits.maxTitleChars > 0 ? rawTitle.slice(0, recipe.limits.maxTitleChars) : "";
  const tags = rawTags.slice(0, recipe.limits.maxTags);
  const content = rawContent.slice(0, recipe.limits.maxContentChars);

  const issues: Array<{ level: "error" | "warn"; message: string }> = [];
  if (recipe.limits.maxTitleChars > 0 && rawTitle.length > recipe.limits.maxTitleChars) {
    issues.push({
      level: "warn",
      message: `标题已按 ${recipe.limits.maxTitleChars} 字上限自动收敛（原 ${rawTitle.length} 字）`,
    });
  }
  if (rawContent.length > recipe.limits.maxContentChars) {
    issues.push({
      level: "warn",
      message: `正文已按 ${recipe.limits.maxContentChars} 字上限收敛（原 ${rawContent.length} 字）`,
    });
  }
  if (rawTags.length > recipe.limits.maxTags) {
    issues.push({
      level: "warn",
      message: `话题标签保留前 ${recipe.limits.maxTags} 个（原 ${rawTags.length} 个）`,
    });
  }
  if (!title && !content) {
    issues.push({ level: "error", message: "标题与正文不能同时为空" });
  }
  if (scheduledAt && !recipe.supportsNativeSchedule) {
    issues.push({
      level: "warn",
      message: `${recipe.displayName}无原生排期接口，将自动降级为安全落草稿`,
    });
  }

  return {
    platformId: recipe.platformId,
    title,
    content,
    tags,
    scheduledAt: recipe.supportsNativeSchedule ? scheduledAt : undefined,
    issues,
  };
}

export function buildStaggeredSchedule(
  platformIds: string[],
  startIso: string,
  intervalMinutes: number,
): Record<string, string> {
  const baseMs = startIso ? Date.parse(startIso) : Date.now() + 2.5 * 3600 * 1000;
  const startMs = Number.isFinite(baseMs) ? baseMs : Date.now() + 2.5 * 3600 * 1000;
  const stepMs = Math.max(5, intervalMinutes || 20) * 60 * 1000;
  const result: Record<string, string> = {};
  platformIds.forEach((id, idx) => {
    result[id] = new Date(startMs + idx * stepMs).toISOString();
  });
  return result;
}
