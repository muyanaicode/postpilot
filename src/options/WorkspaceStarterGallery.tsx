import { AlertCircle, AlertTriangle, ArrowRight, FileText, Globe, Rocket, Sparkles, Video } from "lucide-react";
import { getLocale } from "~postpilot/i18n";
import type { ErrorSummaryGroup } from "~postpilot/platform-limits";

export interface StarterTemplate {
  id: string;
  category: "launch" | "tutorial" | "insight" | "bilingual";
  contentType: "dynamic" | "video" | "article";
  nameZh: string;
  nameEn: string;
  summaryZh: string;
  summaryEn: string;
  titleZh: string;
  titleEn: string;
  contentZh: string;
  contentEn: string;
  tagsZh: string[];
  tagsEn: string[];
  firstCommentZh: string;
  firstCommentEn: string;
  recommendedPlatforms: string[];
}

export interface AppliedStarterPayload {
  id: string;
  contentType: "dynamic" | "video" | "article";
  title: string;
  content: string;
  tags: string[];
  firstComment: string;
  recommendedPlatforms: string[];
}

export interface WorkspaceStarterGalleryProps {
  isEn?: boolean;
  onApplyStarter: (starter: AppliedStarterPayload) => void;
  onTrySample: () => void;
}

export interface ErrorSummaryBannerProps {
  groups: ErrorSummaryGroup[];
  isEn?: boolean;
  onJumpToField: (fieldId: string, targetKey?: string) => void;
}

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: "starter-product-launch",
    category: "launch",
    contentType: "dynamic",
    nameZh: "新品发布",
    nameEn: "Product Launch",
    summaryZh: "3 个亮点清单 + 评论区引流，适合产品上新与功能更新",
    summaryEn: "3-point launch announcement with a clean first-comment link CTA",
    titleZh: "新版本上线：3 步把日常排版时间省一半",
    titleEn: "Just launched: 3 upgrades that cut content prep time in half",
    contentZh:
      "今天正式发布新版更新，专门解决大家反馈最多的 3 个小麻烦：\n\n1. 写完一份正文，自动按各平台字数和标签习惯整理好。\n2. 内置封面裁切与品牌角标，不用来回切软件做图。\n3. 可视化日历拖拽排期，提前把一周内容安排明白。\n\n如果你平时同时维护多个账号，欢迎留言说说你最想省掉哪一步？",
    contentEn:
      "Today we shipped a fresh update focused on the 3 workflow bottlenecks creators asked about most:\n\n1. Write once and automatically fit title, caption, and tag limits per channel.\n2. Crop covers and add your brand mark locally before posting.\n3. Plan the whole week on a drag-and-drop publishing calendar.\n\nWhich step in your weekly posting routine still takes the longest?",
    tagsZh: ["新品上线", "效率工具", "内容创作"],
    tagsEn: ["ProductLaunch", "CreatorTools", "Workflow"],
    firstCommentZh: "完整上手清单和示例模板放在评论区，需要的朋友直接看这里。",
    firstCommentEn: "Full walkthrough checklist and live examples are linked right here in the first comment.",
    recommendedPlatforms: ["DYNAMIC_REDNOTE", "DYNAMIC_DOUYIN", "DYNAMIC_LINKEDIN", "DYNAMIC_X"],
  },
  {
    id: "starter-tutorial-video",
    category: "tutorial",
    contentType: "video",
    nameZh: "教程视频",
    nameEn: "Tutorial Video",
    summaryZh: "60 秒实操步骤脚本，标题无标点，适配短视频多平台",
    summaryEn: "60-second step-by-step video caption ready for Shorts, Reels, and TikTok",
    titleZh: "三步搞定清晰高点击封面",
    titleEn: "3 quick steps to cleaner click-worthy covers",
    contentZh:
      "很多人视频内容很用心，但封面文字太密，刷到时一眼看不清主题。\n\n跟着这 3 步改一下：\n① 选画面最亮、人物主体清晰的那一帧。\n② 标题控制在 10 个字以内，只留最核心的收获。\n③ 角落放上小小品牌标识，既统一形象又不挡重点。\n\n收藏这条，下次发视频前直接对照检查。",
    contentEn:
      "Great videos often get skipped simply because the cover text is too crowded to read on mobile.\n\nTry this 3-step check before you upload:\n1. Scrub to a crisp frame with strong subject contrast.\n2. Keep the headline under 6 words focused on one clear outcome.\n3. Place a subtle corner mark so your feed looks consistent.\n\nSave this checklist for your next upload.",
    tagsZh: ["短视频教程", "封面设计", "新手入门"],
    tagsEn: ["VideoTips", "CreatorTutorial", "ContentStrategy"],
    firstCommentZh: "我整理了各平台推荐的封面比例速查表，有需要回复「封面」即可。",
    firstCommentEn: "Need the aspect-ratio cheat sheet for YouTube, TikTok, and Reels? Drop a comment below.",
    recommendedPlatforms: ["VIDEO_DOUYIN", "VIDEO_REDNOTE", "VIDEO_WEIXINCHANNEL", "VIDEO_BILIBILI", "VIDEO_YOUTUBE"],
  },
  {
    id: "starter-industry-insight",
    category: "insight",
    contentType: "article",
    nameZh: "行业观察",
    nameEn: "Industry Insight",
    summaryZh: "观点先行 + 三条论据 + 行动建议，适合长文专栏与公众号",
    summaryEn: "Lead takeaway + 3 supporting points + practical action step for long-form posts",
    titleZh: "为什么坚持周更的团队，反而花在分发上的时间更少",
    titleEn: "Why teams who publish weekly spend less time on distribution",
    contentZh:
      "最近聊了十多位坚持稳定更新的创作者，发现他们有一个共同习惯：从不把「写内容」和「改格式」混在同一小时里做。\n\n核心做法其实很简单：\n\n一、先打磨一篇主稿\n把观点、案例和结论讲透，不被单个平台的字数框死思路。\n\n二、建立自己的常用素材包\n高频介绍语、品牌口吻和固定结尾提前存好，每次直接套用。\n\n三、用固定节奏错峰排期\n一周集中准备一次，按各平台活跃时间自动发出，把精力留给真正的选题和读者反馈。\n\n你的团队目前是即兴发稿，还是提前排期？欢迎分享你的做法。",
    contentEn:
      "After speaking with a dozen teams that publish every single week without burning out, one pattern stood out: they never mix deep writing with channel reformatting in the same session.\n\nHere is the lightweight system they rely on:\n\n1. Draft one clear master piece first\nFocus on one strong argument and concrete examples before trimming for shorter feeds.\n\n2. Reuse saved brand voice rules and material packs\nKeep recurring intros, tone notes, and calls-to-action ready so every post feels consistent.\n\n3. Schedule in calm weekly batches\nSpace posts across channels on a visual calendar so your creative energy stays on research and audience replies.\n\nDo you publish on the fly or batch-schedule your week?",
    tagsZh: ["内容运营", "行业思考", "长期主义"],
    tagsEn: ["ContentOps", "EditorialStrategy", "CreatorEconomy"],
    firstCommentZh: "如果你有更顺手的周更排期方法，欢迎在评论区一起交流。",
    firstCommentEn: "How does your team balance writing vs. distribution each week? Share your setup below.",
    recommendedPlatforms: ["ARTICLE_WEIXIN", "ARTICLE_ZHIHU", "ARTICLE_MEDIUM", "DYNAMIC_LINKEDIN"],
  },
  {
    id: "starter-bilingual-update",
    category: "bilingual",
    contentType: "dynamic",
    nameZh: "双语动态",
    nameEn: "Bilingual Update",
    summaryZh: "出海品牌与双语创作者常用结构，一稿轻松兼顾海内外动态",
    summaryEn: "Crisp update structure tailored for cross-border founders and global audiences",
    titleZh: "本周进展速览：更稳、更省心的内容发布体验",
    titleEn: "Weekly Build Note: Smoother cross-channel publishing",
    contentZh:
      "本周我们和海外用户一起打磨了两个小细节：\n- 提前标出各平台字数和比例限制，写稿时就能一眼避坑。\n- 支持按品牌分组管理常用语调，不同业务线再也不怕串味。\n\n下周你最希望看到哪一项改进？评论区告诉我。",
    contentEn:
      "Two small quality-of-life improvements we shipped with our community this week:\n- Live character and media limit badges across every selected channel so there are zero last-minute surprises.\n- Reusable brand voice presets per group so each product line keeps its own distinct tone.\n\nWhat should we polish next? Let us know in the replies.",
    tagsZh: ["出海笔记", "产品周报", "创作者更新"],
    tagsEn: ["BuildInPublic", "WeeklyUpdate", "GlobalCreators"],
    firstCommentZh: "欢迎留下你最常发布的 2 个平台，我们会优先做体验优化。",
    firstCommentEn: "Tell us the top 2 channels you publish to most often so we can prioritize them next.",
    recommendedPlatforms: ["DYNAMIC_X", "DYNAMIC_LINKEDIN", "DYNAMIC_THREADS", "DYNAMIC_REDNOTE"],
  },
];

function toAppliedPayload(template: StarterTemplate, isEn: boolean): AppliedStarterPayload {
  return {
    id: template.id,
    contentType: template.contentType,
    title: isEn ? template.titleEn : template.titleZh,
    content: isEn ? template.contentEn : template.contentZh,
    tags: isEn ? [...template.tagsEn] : [...template.tagsZh],
    firstComment: isEn ? template.firstCommentEn : template.firstCommentZh,
    recommendedPlatforms: [...template.recommendedPlatforms],
  };
}

function categoryIcon(category: StarterTemplate["category"]) {
  switch (category) {
    case "launch":
      return <Rocket size={16} aria-hidden="true" />;
    case "tutorial":
      return <Video size={16} aria-hidden="true" />;
    case "insight":
      return <FileText size={16} aria-hidden="true" />;
    case "bilingual":
      return <Globe size={16} aria-hidden="true" />;
  }
}

function contentTypeLabel(contentType: StarterTemplate["contentType"], isEn: boolean): string {
  if (contentType === "video") return isEn ? "Video" : "短视频";
  if (contentType === "article") return isEn ? "Article" : "长文";
  return isEn ? "Post" : "图文动态";
}

export function WorkspaceStarterGallery({ isEn: isEnProp, onApplyStarter, onTrySample }: WorkspaceStarterGalleryProps) {
  const isEn = isEnProp ?? !getLocale().toLowerCase().startsWith("zh");

  return (
    <section
      className="pp-panel"
      data-view="starter-gallery"
      aria-labelledby="pp-starter-gallery-heading"
      style={{ padding: "20px 22px", marginBottom: 18 }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          paddingBottom: 16,
          borderBottom: "1px solid var(--line)",
        }}>
        <div style={{ minWidth: 0, flex: "1 1 280px" }}>
          <h2
            id="pp-starter-gallery-heading"
            style={{
              margin: 0,
              fontSize: 16,
              fontWeight: 650,
              color: "var(--ink)",
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}>
            <Sparkles size={17} aria-hidden="true" style={{ color: "var(--accent)", flex: "none" }} />
            <span>
              {isEn ? "Not sure where to start? Try a sample post first" : "不知道从哪开始？先试一条示例内容"}
            </span>
          </h2>
          <p className="pp-muted" style={{ margin: "6px 0 0", fontSize: 13 }}>
            {isEn
              ? "See how one draft adapts across channels in seconds. Nothing publishes until you confirm."
              : "点一下就能看到各平台自动排版与字数检查效果，不会真的发出去，随时可修改或清空。"}
          </p>
        </div>

        <button
          type="button"
          className="pp-primary"
          data-action="try-sample-post"
          onClick={onTrySample}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 7,
            padding: "10px 16px",
            borderRadius: "var(--radius-sm)",
            fontWeight: 600,
            fontSize: 13,
            whiteSpace: "nowrap",
            cursor: "pointer",
          }}>
          <Sparkles size={15} aria-hidden="true" />
          <span>{isEn ? "Try Sample Post" : "一键试发示例内容"}</span>
        </button>
      </div>

      <div style={{ marginTop: 14 }}>
        <p className="pp-muted" style={{ margin: "0 0 10px", fontSize: 12, fontWeight: 600 }}>
          {isEn ? "Or pick a ready-to-edit starter template:" : "或任选一个常用创作模板直接开写："}
        </p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {STARTER_TEMPLATES.map((template) => {
            const name = isEn ? template.nameEn : template.nameZh;
            const summary = isEn ? template.summaryEn : template.summaryZh;
            const previewTitle = isEn ? template.titleEn : template.titleZh;
            const tags = isEn ? template.tagsEn : template.tagsZh;

            return (
              <article
                key={template.id}
                data-starter-id={template.id}
                style={{
                  border: "1px solid var(--line)",
                  borderRadius: "var(--radius-sm)",
                  background: "var(--canvas)",
                  padding: "13px 14px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  minWidth: 0,
                }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      fontWeight: 650,
                      fontSize: 14,
                      color: "var(--ink)",
                    }}>
                    <span style={{ color: "var(--accent-ink)", display: "inline-flex" }}>
                      {categoryIcon(template.category)}
                    </span>
                    {name}
                  </span>
                  <span
                    style={{
                      fontSize: 11,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "var(--accent-soft)",
                      color: "var(--accent-ink)",
                      fontWeight: 600,
                      flex: "none",
                    }}>
                    {contentTypeLabel(template.contentType, isEn)}
                  </span>
                </div>

                <p className="pp-muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.5 }}>
                  {summary}
                </p>

                <p
                  style={{
                    margin: 0,
                    fontSize: 12,
                    color: "var(--ink)",
                    background: "var(--paper)",
                    border: "1px solid var(--line)",
                    borderRadius: 6,
                    padding: "6px 9px",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}>
                  {previewTitle}
                </p>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    marginTop: "auto",
                    paddingTop: 4,
                    flexWrap: "wrap",
                  }}>
                  <span className="pp-muted" style={{ fontSize: 11 }}>
                    {tags.slice(0, 3).join(" · ")}
                  </span>
                  <button
                    type="button"
                    data-action={`apply-starter-${template.id}`}
                    onClick={() => onApplyStarter(toAppliedPayload(template, isEn))}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: 12,
                      padding: "5px 10px",
                      borderRadius: 6,
                      border: "1px solid var(--line-strong)",
                      background: "var(--paper)",
                      color: "var(--ink)",
                      cursor: "pointer",
                      fontWeight: 600,
                    }}>
                    <span>{isEn ? "Use Template" : "使用此模板"}</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function ErrorSummaryBanner({ groups, isEn: isEnProp, onJumpToField }: ErrorSummaryBannerProps) {
  const isEn = isEnProp ?? !getLocale().toLowerCase().startsWith("zh");

  const nonEmptyGroups = groups.filter((group) => group.errors.length > 0 || group.warnings.length > 0);
  if (nonEmptyGroups.length === 0) return null;

  const totalErrors = nonEmptyGroups.reduce((sum, group) => sum + group.errors.length, 0);
  const totalWarnings = nonEmptyGroups.reduce((sum, group) => sum + group.warnings.length, 0);
  const hasErrors = totalErrors > 0;

  const summaryText = isEn
    ? `${totalErrors > 0 ? `${totalErrors} item${totalErrors === 1 ? "" : "s"} to fix` : ""}${
        totalErrors > 0 && totalWarnings > 0 ? ", " : ""
      }${totalWarnings > 0 ? `${totalWarnings} reminder${totalWarnings === 1 ? "" : "s"}` : ""} across ${
        nonEmptyGroups.length
      } target${nonEmptyGroups.length === 1 ? "" : "s"} · Click any item to jump right to the field`
    : `${totalErrors > 0 ? `发现 ${totalErrors} 项待修改` : ""}${
        totalErrors > 0 && totalWarnings > 0 ? "，" : ""
      }${totalWarnings > 0 ? `${totalWarnings} 条温馨提醒` : ""}（共 ${nonEmptyGroups.length} 个目标）· 点击任意一条直达对应输入框`;

  return (
    <details
      open={hasErrors || undefined}
      data-component="error-summary-banner"
      aria-live="polite"
      style={{
        border: `1px solid ${hasErrors ? "var(--danger)" : "var(--amber)"}`,
        borderRadius: "var(--radius-sm)",
        background: hasErrors
          ? "color-mix(in oklch, var(--danger) 7%, var(--paper))"
          : "color-mix(in oklch, var(--amber) 8%, var(--paper))",
        padding: "11px 14px",
        marginBottom: 14,
      }}>
      <summary
        style={{
          cursor: "pointer",
          fontWeight: 650,
          fontSize: 13,
          color: hasErrors ? "var(--danger)" : "var(--amber)",
          display: "list-item",
        }}>
        {summaryText}
      </summary>

      <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
        {nonEmptyGroups.map((group) => (
          <div
            key={group.targetKey}
            data-summary-target={group.targetKey}
            style={{
              background: "var(--paper)",
              border: "1px solid var(--line)",
              borderRadius: 8,
              padding: "9px 11px",
            }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                marginBottom: 6,
                flexWrap: "wrap",
              }}>
              <strong style={{ fontSize: 12, color: "var(--ink)" }}>{group.label}</strong>
              <span className="pp-muted" style={{ fontSize: 11 }}>
                {isEn
                  ? `${group.errors.length} error${group.errors.length === 1 ? "" : "s"} · ${group.warnings.length} tip${group.warnings.length === 1 ? "" : "s"}`
                  : `${group.errors.length} 项待改 · ${group.warnings.length} 条提醒`}
              </span>
            </div>

            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
              {[...group.errors, ...group.warnings].map((item) => {
                const isErr = item.level === "error";
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      data-jump-field={item.fieldId}
                      data-jump-target={group.targetKey}
                      onClick={() => onJumpToField(item.fieldId, group.targetKey)}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "flex-start",
                        justifyContent: "space-between",
                        gap: 10,
                        textAlign: "left",
                        padding: "7px 9px",
                        borderRadius: 6,
                        border: "1px solid var(--line)",
                        background: "var(--canvas)",
                        color: "var(--ink)",
                        cursor: "pointer",
                        fontSize: 12,
                      }}>
                      <span style={{ display: "flex", alignItems: "flex-start", gap: 7, minWidth: 0 }}>
                        {isErr ? (
                          <AlertCircle
                            size={14}
                            aria-hidden="true"
                            style={{ color: "var(--danger)", marginTop: 2, flex: "none" }}
                          />
                        ) : (
                          <AlertTriangle
                            size={14}
                            aria-hidden="true"
                            style={{ color: "var(--amber)", marginTop: 2, flex: "none" }}
                          />
                        )}
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: "block", fontWeight: isErr ? 600 : 500 }}>{item.message}</span>
                          {item.fixHint && (
                            <span className="pp-muted" style={{ display: "block", fontSize: 11, marginTop: 2 }}>
                              {item.fixHint}
                            </span>
                          )}
                        </span>
                      </span>
                      <span
                        style={{
                          color: "var(--accent-ink)",
                          fontSize: 11,
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                          flex: "none",
                          marginTop: 1,
                        }}>
                        {isEn ? "Jump →" : "去修改 →"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

export default WorkspaceStarterGallery;
