import type { ArticleData } from "./default";
import { preprocessor } from "./preprocessor";

export async function scrapeCSDNContent(doc: Document): Promise<ArticleData | undefined> {
  const title = doc.querySelector("h1.title-article")?.textContent || "";
  const author = doc.querySelector("a.follow-nickName")?.textContent || "";
  const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
  const content = doc.querySelector("div#content_views")?.innerHTML || "";
  const digest = doc.querySelector('meta[property="og:description"]')?.getAttribute("content") || "";
  if (!title || !content) return;
  return {
    title: title.trim(),
    author: author.trim(),
    cover,
    content: preprocessor(content.trim()),
    digest: digest.trim(),
  };
}

export async function scrapeJianshuContent(doc: Document): Promise<ArticleData | undefined> {
  const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
  const title = doc.querySelector('meta[property="og:title"]')?.getAttribute("content") || "";
  const author = doc.querySelector("span > a")?.textContent || "";
  const content = doc.querySelector("article")?.innerHTML || "";
  const digest = doc.querySelector('meta[property="og:description"]')?.getAttribute("content") || "";
  if (!title || !content) return;

  const parsed = new DOMParser().parseFromString(content.trim(), "text/html");
  parsed.querySelectorAll("div.code-block-extension-header").forEach((element) => element.remove());

  return {
    title: title.trim(),
    author: author.trim(),
    cover,
    content: preprocessor(parsed.body.innerHTML),
    digest: digest.trim(),
  };
}

export async function scrapeJuejinContent(doc: Document): Promise<ArticleData | undefined> {
  const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
  const title = doc.querySelector('meta[itemprop="headline"]')?.getAttribute("content") || "";
  const author = doc.querySelector(".author-name")?.textContent || "";
  const content = doc.querySelector("#article-root")?.innerHTML || "";
  const digest = doc.querySelector('meta[name="description"]')?.getAttribute("content") || "";
  if (!title || !content) return;

  const parsed = new DOMParser().parseFromString(content.trim(), "text/html");
  Array.from(parsed.getElementsByTagName("img")).forEach((img) => {
    if (!img.getAttribute("referrerpolicy")) img.setAttribute("referrerpolicy", "no-referrer");
    const dataSrc = img.getAttribute("data-src");
    if (dataSrc) img.setAttribute("src", dataSrc);
  });
  parsed.querySelectorAll("div.code-block-extension-header").forEach((header) => header.remove());

  return {
    title: title.trim(),
    author: author.trim(),
    cover,
    content: preprocessor(parsed.body.innerHTML),
    digest: digest.trim(),
  };
}

export async function scrapeNotionContent(doc: Document, pageUrl: string): Promise<ArticleData | undefined> {
  const contentElement = doc.querySelector("div.notion-page-content");
  const title = doc.querySelector("title")?.textContent?.trim() || "";
  const content = contentElement?.innerHTML.trim() || "";
  if (!title || !content) return;

  const parsed = new DOMParser().parseFromString(content, "text/html");
  parsed.querySelectorAll("img").forEach((image) => {
    if (!image.referrerPolicy) image.referrerPolicy = "no-referrer";
    const src = image.getAttribute("src");
    if (src && !/^https?:/i.test(src)) {
      try {
        image.setAttribute("src", new URL(src, pageUrl).href);
      } catch {
        // leave relative src untouched if base URL is invalid
      }
    }
  });

  return {
    title,
    author: "",
    cover: doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "",
    content: parsed.body.innerHTML,
    digest: "",
  };
}

export async function scrapeWeixinContent(doc: Document): Promise<ArticleData | undefined> {
  const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
  const title = doc.querySelector("#activity-name")?.textContent || "";
  const author =
    doc.querySelector('meta[name="author"]')?.getAttribute("content") ||
    doc.querySelector("#js_name")?.textContent ||
    "";
  const content = doc.querySelector("#js_content")?.innerHTML || "";
  const digest = doc.querySelector('meta[property="og:description"]')?.getAttribute("content") || "";
  if (!title || !content) return;

  const parsed = new DOMParser().parseFromString(content.trim(), "text/html");
  parsed.querySelectorAll("ul.code-snippet__line-index").forEach((element) => element.remove());
  parsed.querySelectorAll<HTMLElement>("span[data-cover][vid]").forEach((element) => {
    const encodedCover = element.getAttribute("data-cover");
    const videoId = element.getAttribute("vid");
    if (!encodedCover || !videoId) return;
    const image = parsed.createElement("img");
    image.src = decodeURIComponent(encodedCover);
    image.alt = `视频封面 ${videoId}`;
    element.replaceWith(image);
  });

  return {
    title: title.trim(),
    author: author.trim(),
    cover,
    content: preprocessor(parsed.body.innerHTML),
    digest: digest.trim(),
  };
}

export async function scrapeXContent(doc: Document): Promise<ArticleData | undefined> {
  const title =
    doc.querySelector("div[data-testid='twitter-article-title']")?.textContent?.trim() ||
    doc.querySelector("title")?.textContent?.trim() ||
    "";
  const author = doc.querySelector("div[data-testid='User-Name'] a")?.textContent?.trim() || "";
  const contentElement = doc.querySelector<HTMLElement>("div[data-testid='longformRichTextComponent'] > div");
  const content = contentElement?.textContent?.trim() ? contentElement.innerHTML.trim() : "";
  if (!title || !content) return;

  return {
    title,
    author,
    cover: doc.querySelector('div[data-testid="tweetPhoto"] img')?.getAttribute("src") || "",
    content,
    digest: doc.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() || "",
  };
}

export async function scrapeYuqueContent(doc: Document): Promise<ArticleData | undefined> {
  const title = doc.querySelector("h1#article-title")?.textContent?.trim() || "";
  const content = doc.querySelector("div.yuque-doc-content")?.innerHTML?.trim() || "";
  if (!title || !content) return;

  const parsed = new DOMParser().parseFromString(content, "text/html");
  parsed.querySelectorAll("div.ne-ui-image-ocr-mask, button").forEach((element) => element.remove());
  const normalizedTags = parsed.body.innerHTML.replace(/<ne-/g, "<").replace(/<\/ne-/g, "</");

  return {
    title,
    author: "",
    cover: doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "",
    content: preprocessor(normalizedTags),
    digest: doc.querySelector('meta[property="og:description"]')?.getAttribute("content")?.trim() || "",
  };
}

export async function scrapeZhihuContent(doc: Document): Promise<ArticleData | undefined> {
  const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
  const title = doc.querySelector('meta[property="og:title"]')?.getAttribute("content") || "";
  const author = doc.querySelector("span.AuthorInfo-name")?.textContent || "";
  const content = doc.querySelector("div.RichText.ztext.Post-RichText")?.innerHTML || "";
  const digest = doc.querySelector('meta[property="og:description"]')?.getAttribute("content") || "";
  if (!title || !content) return;

  return {
    title: title.trim(),
    author: author.trim(),
    cover,
    content: preprocessor(content.trim()),
    digest: digest.trim(),
  };
}
