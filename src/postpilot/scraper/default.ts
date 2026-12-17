import { Readability } from "@mozilla/readability";
import {
  scrapeCSDNContent,
  scrapeJianshuContent,
  scrapeJuejinContent,
  scrapeNotionContent,
  scrapeWeixinContent,
  scrapeXContent,
  scrapeYuqueContent,
  scrapeZhihuContent,
} from "./custom";
import { preprocessor } from "./preprocessor";
import { type SiteScraperConfig, scrapeConfiguredSite } from "./site";

export interface ArticleData {
  title: string;
  author: string;
  cover: string;
  content: string;
  digest: string;
}

const CONFIGURED_SITE_SCRAPERS: Record<string, SiteScraperConfig> = {
  "https://baijiahao.baidu.com/s": {
    label: "baijiahao",
    title: [{ selector: "div#header" }],
    author: [{ selector: 'span[data-testid="author-name"]' }],
    cover: [{ selector: 'meta[property="og:image"]', attribute: "content" }],
    content: ['div[data-testid="article"]'],
    digest: [{ selector: 'meta[name="description"]', attribute: "content" }],
  },
  "https://caifuhao.eastmoney.com/news/": {
    label: "eastmoney",
    title: [{ selector: "h1.article-title" }],
    author: [{ selector: "a.auth.name" }],
    cover: [{ selector: 'meta[property="og:image"]', attribute: "content" }],
    content: ["div.article-body"],
  },
  "ifeng.com/c/": {
    label: "ifeng",
    title: [{ selector: 'meta[property="og:title"]', attribute: "content" }],
    author: [{ selector: "a.author-name" }],
    cover: [{ selector: 'meta[property="og:image"]', attribute: "content" }],
    content: ["div.index_main_content_j-HoG"],
    digest: [{ selector: 'meta[property="og:description"]', attribute: "content" }],
  },
  "https://www.163.com/dy/article/": {
    label: "netease",
    title: [{ selector: "h1.post_title" }],
    author: [{ selector: ".post_info > a" }],
    cover: [{ selector: 'meta[property="og:image"]', attribute: "content" }],
    content: ["div.post_body"],
    digest: [{ selector: 'meta[property="og:description"]', attribute: "content" }],
  },
  "https://new.qq.com/": {
    label: "qq-news",
    title: [{ selector: "div.content-article > h1" }],
    author: [{ selector: 'meta[property="article:author"]', attribute: "content" }],
    cover: [{ selector: 'meta[property="og:image"]', attribute: "content" }],
    content: ["div.article-content-wrap"],
    digest: [{ selector: 'meta[property="og:description"]', attribute: "content" }],
  },
  "https://www.sohu.com/a/": {
    label: "sohu",
    title: [{ selector: 'meta[property="og:title"]', attribute: "content" }],
    author: [{ selector: "a.author-name" }],
    cover: [{ selector: 'meta[property="og:image"]', attribute: "content" }],
    content: ["div.content-main-detail", "article"],
    digest: [{ selector: 'meta[property="og:description"]', attribute: "content" }],
  },
  "https://t.10jqka.com.cn/": {
    label: "tonghuashun",
    title: [{ selector: "div.detail-title" }],
    author: [{ selector: "a.post-author" }],
    cover: [{ selector: 'meta[property="og:image"]', attribute: "content" }],
    content: ["div.post-text-main"],
  },
  "https://www.toutiao.com/article/": {
    label: "toutiao",
    title: [{ selector: "div.article-content > h1" }],
    author: [{ selector: "span.name" }],
    cover: [{ selector: 'meta[property="og:image"]', attribute: "content" }],
    content: ["article"],
    digest: [{ selector: 'meta[name="description"]', attribute: "content" }],
  },
  "https://xueqiu.com/": {
    label: "xueqiu",
    title: [{ selector: "h1.article__bd__title" }],
    author: [{ selector: ".avatar__name > a" }],
    cover: [{ selector: 'meta[property="og:image"]', attribute: "content" }],
    content: ["div.article__bd__detail"],
    digest: [{ selector: 'meta[name="description"]', attribute: "content" }],
  },
};

export async function scrapeContentFromDocument(doc: Document, pageUrl: string): Promise<ArticleData | undefined> {
  const customMap: Record<string, () => Promise<ArticleData | undefined>> = {
    "https://blog.csdn.net/": () => scrapeCSDNContent(doc),
    "https://www.yuque.com/": () => scrapeYuqueContent(doc),
    "https://x.com/": () => scrapeXContent(doc),
    "notion.site/": () => scrapeNotionContent(doc, pageUrl),
    "https://zhuanlan.zhihu.com/p/": () => scrapeZhihuContent(doc),
    "https://mp.weixin.qq.com/s/": () => scrapeWeixinContent(doc),
    "https://juejin.cn/post/": () => scrapeJuejinContent(doc),
    "https://www.jianshu.com/p/": () => scrapeJianshuContent(doc),
  };

  for (const [key, handler] of Object.entries(customMap)) {
    const matched = key.startsWith("http") ? pageUrl.startsWith(key) : pageUrl.includes(key);
    if (matched) {
      const article = await handler();
      if (article?.content) return article;
    }
  }

  for (const [key, config] of Object.entries(CONFIGURED_SITE_SCRAPERS)) {
    const matched = key.startsWith("http") ? pageUrl.startsWith(key) : pageUrl.includes(key);
    if (matched) {
      const article = await scrapeConfiguredSite(doc, config);
      if (article?.content) return article;
    }
  }

  return defaultScraper(doc);
}

async function defaultScraper(doc: Document): Promise<ArticleData | undefined> {
  const article = new Readability(doc.cloneNode(true) as Document).parse();
  if (!article?.content || !article?.title) return;

  const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
  const title = article.title || "";
  const content = article.content || "";
  const excerpt = article.excerpt || "";

  return {
    title: title.trim(),
    author: "",
    cover,
    content: preprocessor(content.trim()),
    digest: excerpt.trim(),
  };
}
