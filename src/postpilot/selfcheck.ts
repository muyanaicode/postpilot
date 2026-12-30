// 运行：node src/postpilot/selfcheck.ts
import assert from "node:assert/strict";
import { getProfile as getAgentProfile } from "../../agent/core/profiles.ts";
import {
  type PublicationTarget,
  canConfirmPlatformDraft,
  publicationState,
  publicationUrl,
} from "../../agent/core/publication.ts";
import { applyVariant, hasPublishableContent, lint, ruleAdapt, sanitizeWeixinChannelShortTitle } from "./adapt.ts";
import { buildUpgradeUrl, fallbackCommercialCatalog } from "./commercial-catalog.ts";
import {
  FIRST_PARTY_CONSOLE_HOSTS,
  GTM_LANDING_URL,
  GTM_SUITE_CTA_LABEL,
  PAIBAOWORK_CONSOLE_ORIGIN,
  PULSEAGENT_CONSOLE_ORIGIN,
  resolveConsoleBrand,
  resolveConsoleOrigin,
  resolveConsoleSuiteUrl,
} from "./gtm.ts";
import { parseTags, renderMarkdown } from "./markup.ts";
import { mergePreparedPlatformAssets } from "./platform-assets.ts";
import { getProfile } from "./profiles.ts";
import { isAutoPublishVerified, unverifiedAutoPublishPlatforms } from "./publish-capabilities.ts";
import { supportsNativeScheduling } from "./scheduling.ts";

const x = getProfile("DYNAMIC_X");
const v = ruleAdapt({ title: "t", content: "a".repeat(400), tags: ["#ai#", "ai", "go", "rust"] }, x);
assert.deepEqual(v.tags, ["ai", "go"]); // 去 #、去重、限量
assert.equal([...(v.content ?? "")].length, 280 - (2 + 2) - (2 + 2));
assert.deepEqual(lint(v, x), []);
assert.equal(lint({ ...v, content: "a".repeat(300) }, x)[0].level, "error");

const red = getProfile("DYNAMIC_REDNOTE");
assert.equal(ruleAdapt({ title: "一二三四五六七八九十一二三四五六七八九十多出", content: "x" }, red).title?.length, 20);
assert.ok(
  lint({ content: "全网最好 加微信" }, red).some(
    (i) => i.key === "ppLintRisky" && String(i.subs?.[0]).includes("最好"),
  ),
);

const merged = applyVariant({ title: "a", content: "b", images: [] }, { title: "A", tags: ["t"] });
assert.deepEqual(merged, { title: "A", content: "b", images: [], tags: ["t"] });
assert.equal(applyVariant(merged, undefined), merged);
const preparedVariants = mergePreparedPlatformAssets(
  { VIDEO_BILIBILI: { title: "已确认标题", content: "已确认正文" } },
  {
    VIDEO_BILIBILI: {
      title: "不得覆盖",
      platformAssets: { cover: { name: "1280x720", url: "blob:cover" } },
    },
  },
);
assert.equal(preparedVariants?.VIDEO_BILIBILI?.title, "已确认标题");
assert.equal(preparedVariants?.VIDEO_BILIBILI?.content, "已确认正文");
assert.equal(
  applyVariant({ title: "母版", cover: { name: "旧", url: "old" } }, preparedVariants?.VIDEO_BILIBILI).cover.name,
  "1280x720",
);
const article = applyVariant(
  { title: "Original", htmlContent: "<p>Old body</p>", markdownContent: "Old body", digest: "Old summary" },
  { title: "Adapted", content: "# Platform body\n\n**Important**", description: "" },
);
assert.equal(article.markdownContent, "# Platform body\n\n**Important**");
assert.equal(article.htmlContent, "<h1>Platform body</h1>\n<p><strong>Important</strong></p>\n");
assert.equal(article.digest, "");
assert.equal(
  applyVariant({ title: "Video", content: "Body", video: {} }, { description: "SEO description" }).description,
  "SEO description",
);
assert.deepEqual(parseTags("#AI，growth #AI ##平台#"), ["AI", "growth", "平台"]);
assert.doesNotMatch(
  renderMarkdown("<script>alert(1)</script>\n\n[click](javascript:alert(1))"),
  /<script>|href="javascript:/,
);
assert.equal(getProfile("DYNAMIC_REDNOTE"), getAgentProfile("DYNAMIC_REDNOTE"));
assert.equal(getProfile("DYNAMIC_X"), getAgentProfile("DYNAMIC_X"));
assert.equal(getAgentProfile("constructor"), undefined);
assert.equal(hasPublishableContent({}, 1, { kind: "dynamic" }), true);
assert.equal(
  lint({}, red, 1, { kind: "dynamic" }).some((issue) => issue.key === "ppLintEmpty"),
  false,
);
assert.equal(hasPublishableContent({ title: "Video" }, 0, { kind: "video", videoCount: 1 }), true);
assert.equal(hasPublishableContent({}, 0, { kind: "dynamic" }), false);
assert.equal(hasPublishableContent({}, 0, { kind: "dynamic", audioCount: 1 }), false);
assert.equal(
  lint({ content: "text" }, x, 0, { kind: "dynamic", audioCount: 1 }).some(
    (issue) => issue.key === "wsUnsupportedMediaType",
  ),
  true,
);
assert.equal(hasPublishableContent({}, 1, { kind: "article" }), false);
assert.equal(ruleAdapt({ content: "body", tags: ["tag"] }, { ...x, bodyMax: 5 }).content, "");
assert.equal(ruleAdapt({ content: "12345", tags: ["😀"] }, { ...x, bodyMax: 5 }).content, "12");
const targets = (...states: PublicationTarget["state"][]): PublicationTarget[] =>
  states.map((state, index) => ({ id: `${index}`, platform: "test", state, attempts: 0, updatedAt: 0 }));
assert.equal(publicationState(targets("queued")), "queued");
assert.equal(publicationState(targets("confirmed_published", "needs_review")), "needs_review");
assert.equal(publicationState(targets("confirmed_draft", "confirmed_published")), "partial");
assert.equal(publicationState(targets("confirmed_draft", "failed")), "partial");
assert.equal(publicationState(targets("confirmed_published", "confirmed_published")), "confirmed_published");
assert.equal(publicationUrl("https://example.com/post/1?token=private#fragment"), "https://example.com/post/1");
assert.equal(publicationUrl("https://user:password@example.com/post/1"), undefined);
assert.equal(publicationUrl("javascript:alert(1)"), undefined);
assert.equal(canConfirmPlatformDraft("DYNAMIC_WEBHOOK"), false);
assert.equal(isAutoPublishVerified("VIDEO_X"), true);
assert.equal(isAutoPublishVerified("DYNAMIC_X"), true);
assert.equal(isAutoPublishVerified("DYNAMIC_REDNOTE"), false);
assert.deepEqual(unverifiedAutoPublishPlatforms(["VIDEO_X", "DYNAMIC_REDNOTE"]), ["DYNAMIC_REDNOTE"]);
assert.equal(supportsNativeScheduling("VIDEO_BILIBILI"), true);
assert.equal(getProfile("VIDEO_KUAISHOU").tagMax, 4);
assert.equal(getProfile("VIDEO_ZHIHU").titleMax, 50);
assert.equal(getProfile("VIDEO_WEIBO").titleMax, 30);
const variantVideo = applyVariant(
  { title: "M", content: "B", video: { name: "v9.mp4", url: "u9" } },
  {
    title: "B站标题",
    video: { name: "v16.mp4", url: "u16" },
    scheduledPublishTime: 1800000000000,
    category: "知识 -> 商业财经",
    original: true,
    platformAssets: { horizontalCover: { name: "hc.jpg", url: "hc" } },
  },
);
assert.equal(variantVideo.video.name, "v16.mp4");
assert.equal(variantVideo.scheduledPublishTime, 1800000000000);
assert.equal(variantVideo.category, "知识 -> 商业财经");
assert.equal(variantVideo.original, true);
assert.equal(variantVideo.horizontalCover.name, "hc.jpg");
assert.equal(GTM_SUITE_CTA_LABEL, "Agentic MarTech →");
assert.equal(GTM_LANDING_URL.includes("paibao.ai"), false);
assert.equal(resolveConsoleBrand("auto", "zh-CN"), "paibaowork");
assert.equal(resolveConsoleBrand("auto", "zh-Hans"), "paibaowork");
assert.equal(resolveConsoleBrand("auto", "zh_CN"), "paibaowork");
assert.equal(resolveConsoleBrand("auto", "zh-TW"), "pulseagent");
assert.equal(resolveConsoleBrand("auto", "zh-Hant"), "pulseagent");
assert.equal(resolveConsoleBrand("auto", "en"), "pulseagent");
assert.equal(resolveConsoleBrand("auto", "es"), "pulseagent");
assert.equal(resolveConsoleBrand("auto", "de"), "pulseagent");
assert.equal(resolveConsoleBrand("auto", "fr"), "pulseagent");
assert.equal(resolveConsoleBrand("auto", "ja"), "pulseagent");
assert.equal(resolveConsoleBrand("auto", "pt"), "pulseagent");
assert.equal(resolveConsoleBrand("auto", ""), "pulseagent");
assert.equal(resolveConsoleBrand("pulseagent", "zh-CN"), "pulseagent");
assert.equal(resolveConsoleBrand("paibaowork", "en"), "paibaowork");
assert.equal(resolveConsoleOrigin("paibaowork"), PAIBAOWORK_CONSOLE_ORIGIN);
assert.equal(resolveConsoleOrigin("pulseagent"), PULSEAGENT_CONSOLE_ORIGIN);
assert.equal(
  resolveConsoleSuiteUrl({ preferredBrand: "paibaowork", surface: "social" }),
  "https://console.paibaowork.com/social",
);
assert.equal(
  resolveConsoleSuiteUrl({ preferredBrand: "pulseagent", surface: "social" }),
  "https://console.pulseagent.io/social",
);
assert.equal(
  resolveConsoleSuiteUrl({ preferredBrand: "paibaowork", surface: "geo-operator" }),
  "https://geo.paibaowork.com/geo-app/content",
);
assert.equal(
  resolveConsoleSuiteUrl({ preferredBrand: "pulseagent", surface: "geo-operator" }),
  "https://geo.pulseagent.io/geo-app/content",
);
assert.equal(
  resolveConsoleSuiteUrl({ preferredBrand: "pulseagent", surface: "geo-content" }),
  "https://geo.pulseagent.io/geo-app/content",
);
assert.equal(
  resolveConsoleSuiteUrl({ preferredBrand: "pulseagent", surface: "agents" }),
  "https://console.pulseagent.io/agents",
);
assert.equal(
  resolveConsoleSuiteUrl({ preferredBrand: "paibaowork", surface: "help" }),
  "https://console.paibaowork.com/help",
);
assert.equal(
  resolveConsoleSuiteUrl({ preferredBrand: "pulseagent", surface: "buy" }),
  "https://console.pulseagent.io/buy",
);
assert.equal(
  buildUpgradeUrl(PULSEAGENT_CONSOLE_ORIGIN, "pulseagent", "en", "postpilot-pro"),
  "https://console.pulseagent.io/buy?currency=USD&lang=en&plan=postpilot-pro",
);
const cnCat = fallbackCommercialCatalog("paibaowork", "zh");
assert.equal(cnCat.tiers.length, 3);
assert.equal(cnCat.tiers[0].monthlyCny, 0);
assert.equal(cnCat.tiers[1].monthlyCny, 68);
assert.equal(cnCat.tiers[2].monthlyCny, 399);
const glCat = fallbackCommercialCatalog("pulseagent", "en");
assert.equal(glCat.tiers[1].monthlyUsd, 19);
assert.equal(glCat.tiers[2].monthlyUsd, 79);
assert.equal(/[\u4e00-\u9fff]|paibaowork|派宝|paibao\.ai/i.test(JSON.stringify(glCat)), false);
assert.ok(FIRST_PARTY_CONSOLE_HOSTS.includes("console.paibaowork.com"));
assert.ok(FIRST_PARTY_CONSOLE_HOSTS.includes("console.pulseagent.io"));
assert.equal(
  FIRST_PARTY_CONSOLE_HOSTS.some((h) => h.includes("paibao.ai")),
  false,
);
const wxProfile = getProfile("VIDEO_WEIXINCHANNEL");
assert.equal(wxProfile.titleMin, 6);
assert.equal(wxProfile.titleMax, 16);
assert.equal(wxProfile.titleNoPunctuation, true);
const wxSanitized1 = sanitizeWeixinChannelShortTitle("净利0.32%！中外企服财报对比");
assert.match(wxSanitized1, /^[\u4e00-\u9fffA-Za-z0-9 ]+$/);
assert.ok([...wxSanitized1].length >= 6 && [...wxSanitized1].length <= 16);
assert.ok(wxSanitized1.includes("百分之0点32"));
assert.equal(sanitizeWeixinChannelShortTitle("近90%国资LP 创投逻辑变了"), "近百分之90国资LP创投逻辑变了");
assert.equal(sanitizeWeixinChannelShortTitle("短", { enforceMinLength: true }), "");
const wxFallback = sanitizeWeixinChannelShortTitle("短", {
  enforceMinLength: true,
  fallbackText: "#SaaS 海外甲方习惯为标准化软件付费！",
});
assert.match(wxFallback, /^[\u4e00-\u9fffA-Za-z0-9 ]{6,16}$/);
const wxAdapted = ruleAdapt({ title: "净利0.32%！中外企服财报对比", content: "正文" }, wxProfile);
assert.match(wxAdapted.title ?? "", /^[\u4e00-\u9fffA-Za-z0-9 ]{6,16}$/);
assert.equal(
  lint({ title: "净利0.32% 对比", content: "正文" }, wxProfile).some((i) => i.key === "ppLintTitleNoPunct"),
  true,
);
assert.equal(
  lint({ title: "太短了", content: "正文" }, wxProfile).some((i) => i.key === "ppLintTitleMin"),
  true,
);
console.log("postpilot selfcheck ok");
