/**
 * Outlier Content Shape Analyzer (Greg Isenberg Ch. 7 Clean-Room Method).
 *
 * Filters creator posts scoring >= multiplier * medianViews (default 5x),
 * ranks up to maxOutliers (default 20), and extracts ONLY reusable structural
 * blueprints (hook type, promise pattern, shape, turn marker, repeated comment
 * questions). Enforces a strict Zero-Copy Guard: no verbatim scripts, sentences,
 * URLs, or handles are emitted.
 */

export interface CreatorPostSample {
  readonly id: string;
  readonly views: number;
  readonly text: string;
  readonly durationSeconds?: number;
  readonly comments?: readonly string[];
}

export type First3sHookType =
  | "contrarian_claim"
  | "number_shock"
  | "visual_proof"
  | "question_gap"
  | "direct_promise"
  | "story_cold_open";

export type PromisePattern =
  | "time_saved"
  | "revenue_or_cost"
  | "teardown_playbook"
  | "comparison_verdict"
  | "tool_workflow"
  | "unspecified";

export type StructureShape =
  | "list_steps"
  | "problem_solution_cta"
  | "data_proof_breakdown"
  | "before_after_reveal"
  | "thread_teardown"
  | "narrative_arc";

export type TurnMarker = "reversal_but" | "data_twist" | "reveal_moment" | "pitfall_warning" | "none_detected";

export interface OutlierShapeRecord {
  readonly outlierId: string;
  readonly views: number;
  readonly multipleOfMedian: number;
  readonly durationBucket: string;
  readonly first3sHookType: First3sHookType;
  readonly promisePattern: PromisePattern;
  readonly structureShape: StructureShape;
  readonly turnMarker: TurnMarker;
  readonly repeatQuestionsFromComments: readonly string[];
  readonly copyGuard: "shape_only_no_verbatim_text";
}

export interface OutlierAnalysisOptions {
  readonly minMultiplier?: number;
  readonly maxOutliers?: number;
}

export interface OutlierAnalysisReport {
  readonly totalPostsAnalyzed: number;
  readonly medianViews: number;
  readonly minMultiplier: number;
  readonly thresholdViews: number;
  readonly outlierCount: number;
  readonly outliers: readonly OutlierShapeRecord[];
  readonly sharedPatterns: {
    readonly dominantHookType: First3sHookType | null;
    readonly dominantPromisePattern: PromisePattern | null;
    readonly dominantStructureShape: StructureShape | null;
    readonly dominantTurnMarker: TurnMarker | null;
    readonly topRepeatedQuestions: readonly string[];
  };
  readonly copyGuard: "shape_only_no_verbatim_text";
}

export function computeMedianViews(posts: readonly CreatorPostSample[]): number {
  const vals = posts
    .map((p) => Number(p.views))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (vals.length === 0) return 0;
  const mid = Math.floor(vals.length / 2);
  if (vals.length % 2 === 1) return vals[mid] ?? 0;
  return ((vals[mid - 1] ?? 0) + (vals[mid] ?? 0)) / 2;
}

function durationBucket(seconds?: number): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "text_or_unknown";
  if (seconds <= 15) return "0-15s";
  if (seconds <= 45) return "16-45s";
  if (seconds <= 90) return "46-90s";
  return "90s+";
}

function classifyHook(firstLine: string): First3sHookType {
  const s = firstLine.trim();
  if (/(\?|？|为什么|怎么|how\s+to|why\s+does|what\s+if)/i.test(s)) return "question_gap";
  if (/(stop\s+|don't\s+|nobody\s+|wrong\s+|myth\s+|别再|不要再|其实|反常识|killed\s+)/i.test(s)) {
    return "contrarian_claim";
  }
  if (/(\$\d+|\d+%|\d+[x×]|\d+\s*(sites|days|hours|tools|步骤|站|倍|万))/i.test(s)) return "number_shock";
  if (/(before|after|look\s+at|watch\s+|实测|截图|对比|现场)/i.test(s)) return "visual_proof";
  if (/(here'?s\s+how|copy\s+this|playbook|checklist|模板|可直接复制|一套)/i.test(s)) return "direct_promise";
  return "story_cold_open";
}

function classifyPromise(text: string): PromisePattern {
  if (/(reverse\s+engineer|teardown|breakdown|playbook|拆解|复盘|教材)/i.test(text)) return "teardown_playbook";
  if (/(\$\d+|revenue|mrr|arr|cost|fee|save\s+\$|省下|营收|成本|变现|roi)/i.test(text)) return "revenue_or_cost";
  if (/(\bvs\b|alternative|compared|对比|区别|替代)/i.test(text)) return "comparison_verdict";
  if (/(\d+\s*(min|minute|sec|hour|分钟|秒|小时)|faster|save\s+time|省时|自动)/i.test(text)) return "time_saved";
  if (/(workflow|prompt|template|mcp|skill|cron|工作流|提示词|工具)/i.test(text)) return "tool_workflow";
  return "unspecified";
}

function classifyShape(text: string): StructureShape {
  const hasSteps = /(^|\n)\s*(1[\.\)、]|step\s*1)/im.test(text) && /(^|\n)\s*(2[\.\)、]|step\s*2)/im.test(text);
  if (hasSteps) return "list_steps";
  if (/(before[\s\S]{0,120}after|改造前[\s\S]{0,120}改造后|reveal)/i.test(text)) return "before_after_reveal";
  if (/\d+\s*\/\s*\d+|\bbenchmark\b|\btested\s+\d+/i.test(text)) return "data_proof_breakdown";
  if (/(thread|1\/|\n\n[^\n]+\n\n[^\n]+\n\n)/i.test(text) && text.length > 350) return "thread_teardown";
  if (/(problem|pain|issue|痛点|卡住)[\s\S]{0,300}(reply|comment|link|试试|留言|评论)/i.test(text)) {
    return "problem_solution_cta";
  }
  return "narrative_arc";
}

function classifyTurn(text: string): TurnMarker {
  if (/(however|but\s+actually|plot\s+twist|turns\s+out|但是|反转|真相是|结果发现)/i.test(text)) {
    return "reversal_but";
  }
  if (/(trap|mistake|don'?t\s+|never\s+|warning|避坑|千万别|风险|封号)/i.test(text)) {
    return "pitfall_warning";
  }
  if (/(dropped\s+to|only\s+\d+%|0\/\d+|actually\s+\d+|只有\s*\d+%|掉到)/i.test(text)) {
    return "data_twist";
  }
  if (/(reveal|result:|final:|最终|揭晓)/i.test(text)) return "reveal_moment";
  return "none_detected";
}

function normalizeQuestionTopic(raw: string): string | null {
  const cleaned = raw
    .replace(/https?:\/\/\S+/g, "")
    .replace(/@\w+/g, "")
    .replace(/[^\p{L}\p{N}\s?？]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!cleaned || cleaned.length < 4) return null;
  if (!/(\?|？|how|why|where|what|can|does|怎么|如何|有没有|能不能|会不会|多少钱)/i.test(raw)) {
    return null;
  }
  // Emit a short generic topic key (<= 5 words / 32 chars) instead of verbatim comment text.
  const words = cleaned
    .replace(/[\?\？]/g, "")
    .split(" ")
    .filter(Boolean);
  if (words.length <= 5) {
    return cleaned.slice(0, 32).trim();
  }
  return words.slice(0, 4).join(" ").slice(0, 32).trim();
}

function extractRepeatedQuestions(comments: readonly string[] | undefined): string[] {
  if (!comments || comments.length === 0) return [];
  const counts = new Map<string, number>();
  for (const c of comments) {
    const key = normalizeQuestionTopic(c);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([topic]) => topic);
}

function pickDominant<T extends string>(items: readonly T[]): T | null {
  if (items.length === 0) return null;
  const counts = new Map<T, number>();
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  let best: T | null = null;
  let bestCount = -1;
  for (const [k, v] of counts.entries()) {
    if (v > bestCount) {
      best = k;
      bestCount = v;
    }
  }
  return best;
}

export function analyzeOutlierShapes(
  posts: readonly CreatorPostSample[],
  options: OutlierAnalysisOptions = {},
): OutlierAnalysisReport {
  const minMultiplier =
    typeof options.minMultiplier === "number" && options.minMultiplier > 0 ? options.minMultiplier : 5;
  const maxOutliers =
    typeof options.maxOutliers === "number" && options.maxOutliers > 0 ? Math.floor(options.maxOutliers) : 20;

  const medianViews = computeMedianViews(posts);
  const thresholdViews = medianViews * minMultiplier;

  const eligible =
    medianViews <= 0
      ? []
      : posts
          .filter((p) => Number.isFinite(p.views) && p.views >= thresholdViews)
          .sort((a, b) => b.views - a.views)
          .slice(0, maxOutliers);

  const outliers: OutlierShapeRecord[] = eligible.map((post, idx) => {
    const firstLine = (post.text || "").split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
    const multiple = Number((post.views / medianViews).toFixed(2));
    return {
      outlierId: `OUTLIER-${String(idx + 1).padStart(2, "0")}`,
      views: Math.round(post.views),
      multipleOfMedian: multiple,
      durationBucket: durationBucket(post.durationSeconds),
      first3sHookType: classifyHook(firstLine),
      promisePattern: classifyPromise(post.text || ""),
      structureShape: classifyShape(post.text || ""),
      turnMarker: classifyTurn(post.text || ""),
      repeatQuestionsFromComments: extractRepeatedQuestions(post.comments),
      copyGuard: "shape_only_no_verbatim_text",
    };
  });

  const qCounts = new Map<string, number>();
  for (const o of outliers) {
    for (const q of o.repeatQuestionsFromComments) {
      qCounts.set(q, (qCounts.get(q) ?? 0) + 1);
    }
  }

  return {
    totalPostsAnalyzed: posts.length,
    medianViews,
    minMultiplier,
    thresholdViews,
    outlierCount: outliers.length,
    outliers,
    sharedPatterns: {
      dominantHookType: pickDominant(outliers.map((o) => o.first3sHookType)),
      dominantPromisePattern: pickDominant(outliers.map((o) => o.promisePattern)),
      dominantStructureShape: pickDominant(outliers.map((o) => o.structureShape)),
      dominantTurnMarker: pickDominant(outliers.map((o) => o.turnMarker)),
      topRepeatedQuestions: [...qCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([q]) => q),
    },
    copyGuard: "shape_only_no_verbatim_text",
  };
}

/**
 * Verifies no long (>= minChars) verbatim substring from source posts leaked
 * into the serialized shape analysis output.
 */
export function assertNoVerbatimCopy(
  report: OutlierAnalysisReport,
  sourcePosts: readonly CreatorPostSample[],
  minChars = 40,
): { ok: true } | { ok: false; leakedSnippetLength: number } {
  const serialized = JSON.stringify(report).toLowerCase();
  for (const post of sourcePosts) {
    const clean = (post.text || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (clean.length < minChars) continue;
    for (let i = 0; i <= clean.length - minChars; i += 8) {
      const slice = clean.slice(i, i + minChars);
      if (serialized.includes(slice)) {
        return { ok: false, leakedSnippetLength: minChars };
      }
    }
  }
  return { ok: true };
}
