import DOMPurify from "dompurify";
import TurndownService from "turndown";
import { storeMedia } from "~drafts/storage";
import type { Draft } from "~drafts/types";
import type { FileData } from "~sync/common";
import { uiError } from "./i18n";
import { renderMarkdown } from "./markup";

const IMPORT_TIMEOUT_MS = 60_000;
const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
export type ImportedContent = Pick<
  Draft,
  "title" | "content" | "format" | "media" | "author" | "description" | "sourceFile"
>;

export function resolveContent(content: string, urls: Record<string, string>): string {
  let resolved = content;
  for (const [reference, url] of Object.entries(urls)) resolved = resolved.replaceAll(reference, url);
  return resolved;
}

export function articleHtml(draft: Pick<Draft, "content" | "format">, urls: Record<string, string>): string {
  let content = draft.content;
  const localUrls = new Map<string, string>();
  for (const [reference, url] of Object.entries(urls)) {
    if (reference.startsWith("postpilot-media:") && url.startsWith(`blob:chrome-extension://${chrome.runtime.id}/`)) {
      const placeholder = `https://postpilot-media.invalid/${encodeURIComponent(reference)}`;
      content = content.replaceAll(reference, placeholder);
      localUrls.set(placeholder, url);
    } else {
      content = content.replaceAll(reference, url);
    }
  }
  let sanitized = DOMPurify.sanitize(draft.format === "html" ? content : renderMarkdown(content));
  for (const [placeholder, url] of localUrls) sanitized = sanitized.replaceAll(placeholder, url);
  return sanitized;
}

export function articleMarkdown(draft: Pick<Draft, "content" | "format">, urls: Record<string, string>): string {
  return draft.format === "html" ? turndown.turndown(articleHtml(draft, urls)) : resolveContent(draft.content, urls);
}

export function convertFormat(draft: Draft, format: "html" | "markdown", urls: Record<string, string>): string {
  let content = format === "html" ? articleHtml(draft, urls) : articleMarkdown(draft, urls);
  for (const [reference, url] of Object.entries(urls)) content = content.replaceAll(url, reference);
  return content;
}

async function persistAssets(
  content: string,
  format: "html" | "markdown",
  baseUrl?: string,
): Promise<{ content: string; media: FileData[] }> {
  const html = DOMPurify.sanitize(format === "html" ? content : renderMarkdown(content));
  const doc = new DOMParser().parseFromString(html, "text/html");
  const media: FileData[] = [];
  const replacements = new Map<string, string>();
  const elements = [...doc.querySelectorAll("img[src],video[src],audio[src],source[src],a[href]")];
  for (const element of elements) {
    element.removeAttribute("srcset");
    const attribute = element.tagName === "A" ? "href" : "src";
    const raw = element.getAttribute(attribute);
    if (!raw || (attribute === "href" && !/\.(pdf|docx?)(?:[?#]|$)/i.test(raw))) continue;
    if (replacements.has(raw)) {
      element.setAttribute(attribute, replacements.get(raw)!);
      continue;
    }
    let url: URL;
    try {
      url = new URL(raw, baseUrl);
    } catch {
      throw uiError("wsImportAssetFailed");
    }
    if (url.username || url.password || !["http:", "https:", "blob:", "data:"].includes(url.protocol))
      throw uiError("wsImportAssetFailed");
    try {
      const response = await fetch(url.href, { credentials: "omit", signal: AbortSignal.timeout(IMPORT_TIMEOUT_MS) });
      if (!response.ok) throw uiError("wsImportAssetFailed");
      const blob = await response.blob();
      if (attribute === "src" && !/^(image|video|audio)\//.test(blob.type)) throw uiError("wsImportAssetFailed");
      const name =
        url.protocol === "data:"
          ? `image-${media.length + 1}.${blob.type.split("/")[1] || "png"}`
          : decodeURIComponent(url.pathname.split("/").pop() || `attachment-${media.length + 1}`);
      const file = new File([blob], name, { type: blob.type });
      const reference = await storeMedia(file);
      media.push({ name, url: reference, type: file.type, size: file.size });
      replacements.set(raw, reference);
      element.setAttribute(attribute, reference);
    } catch (cause) {
      console.error("PostPilot imported asset failed", cause instanceof Error ? cause.name : "Error");
      throw uiError("wsImportAssetFailed");
    }
  }
  if (format === "html") return { content: doc.body.innerHTML, media };
  let result = content;
  for (const [url, reference] of replacements) result = result.replaceAll(url, reference);
  return { content: result, media };
}

export async function importFile(file: File): Promise<ImportedContent> {
  if (!/\.(md|markdown|txt|html?|docx)$/i.test(file.name)) throw uiError("wsImportUnsupported");
  const format = /\.(html?|docx)$/i.test(file.name) ? "html" : "markdown";
  const content = /\.docx$/i.test(file.name)
    ? (await (await import("mammoth")).convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value
    : await file.text();
  const imported = await persistAssets(content, format);
  const sourceFile = /\.docx$/i.test(file.name)
    ? { name: file.name, type: file.type, size: file.size, url: await storeMedia(file) }
    : undefined;
  return { title: file.name.replace(/\.[^.]+$/, ""), ...imported, format, sourceFile };
}

async function scrapeUrl(url: string): Promise<unknown> {
  const tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id!;
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (cause?: Error) => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(updated);
        chrome.tabs.onRemoved.removeListener(removed);
        cause ? reject(cause) : resolve();
      };
      const updated = (id: number, info: chrome.tabs.TabChangeInfo) => {
        if (id === tabId && info.status === "complete") finish();
      };
      const removed = (id: number) => {
        if (id === tabId) finish(uiError("wsImportEmpty"));
      };
      const timer = setTimeout(() => finish(uiError("wsImportTimeout")), IMPORT_TIMEOUT_MS);
      chrome.tabs.onUpdated.addListener(updated);
      chrome.tabs.onRemoved.addListener(removed);
      chrome.tabs
        .get(tabId)
        .then((current) => {
          if (current.status === "complete") finish();
        })
        .catch((cause) => finish(cause));
    });
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(uiError("wsImportTimeout")), IMPORT_TIMEOUT_MS);
      chrome.tabs
        .sendMessage(tabId, { type: "MULTIPOST_EXTENSION_REQUEST_SCRAPER_START" })
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });
  } finally {
    await chrome.tabs
      .remove(tabId)
      .catch((cause) =>
        console.error("PostPilot import tab cleanup failed", cause instanceof Error ? cause.name : "Error"),
      );
  }
}

export async function importUrl(value: string): Promise<ImportedContent> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw uiError("wsImportInvalidUrl");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw uiError("wsImportInvalidUrl");
  const result = (await scrapeUrl(url.href)) as {
    title?: string;
    content?: string;
    author?: string;
    digest?: string;
  } | null;
  if (!result || typeof result.content !== "string" || !result.content.trim()) throw uiError("wsImportEmpty");
  return {
    title: result.title ?? "",
    format: "html",
    author: result.author,
    description: result.digest,
    ...(await persistAssets(result.content, "html", url.href)),
  };
}
