import type { ArticleData } from "./default";
import { preprocessor } from "./preprocessor";

interface ValueSelector {
  selector: string;
  attribute?: string;
}

export interface SiteScraperConfig {
  label: string;
  title: ValueSelector[];
  author?: ValueSelector[];
  cover?: ValueSelector[];
  content: string[];
  digest?: ValueSelector[];
}

function readFirst(doc: Document, selectors: ValueSelector[] | undefined): string {
  for (const candidate of selectors ?? []) {
    const element = doc.querySelector(candidate.selector);
    const value = candidate.attribute ? element?.getAttribute(candidate.attribute) : element?.textContent;
    if (value?.trim()) return value.trim();
  }
  return "";
}

function readHtml(doc: Document, selectors: string[]): string {
  for (const selector of selectors) {
    const content = doc.querySelector(selector)?.innerHTML;
    if (content?.trim()) return content.trim();
  }
  return "";
}

function normalizeUrl(value: string): string {
  return value.startsWith("//") ? `https:${value}` : value;
}

export async function scrapeConfiguredSite(doc: Document, config: SiteScraperConfig): Promise<ArticleData | undefined> {
  const title = readFirst(doc, config.title);
  const content = readHtml(doc, config.content);
  if (!title || !content) return;

  return {
    title,
    author: readFirst(doc, config.author),
    cover: normalizeUrl(readFirst(doc, config.cover)),
    content: preprocessor(content),
    digest: readFirst(doc, config.digest),
  };
}
