/**
 * Hardened Reddit 2026 Shreddit DOM adapter (https://www.reddit.com/submit).
 * Zero runtime imports invariant (compatible with chrome.scripting.executeScript serialization).
 *
 * Compliance fixes:
 * - NEVER appends #hashtags (Reddit treats hashtags as spam signals).
 * - Detects login_required, account_suspended, and rate-limit/captcha blocks without bypassing them.
 * - Supports platformSettings.subreddit, platformSettings.flair, and platformSettings.postKind.
 * - Uses __ppReadBridgeFile before fetch() and handles data: URIs without fetch("data:").
 * - Returns structured receipts confirming real /r/<sub>/comments/<id> URLs.
 */
import type { DynamicData, FileData, SyncData } from "../common";

export async function DynamicReddit(data: SyncData) {
  const unthrottledSleep = (globalThis as { POSTPILOT_UNTHROTTLED_SLEEP?: (ms: number) => Promise<void> })
    .POSTPILOT_UNTHROTTLED_SLEEP;
  const sleep = (ms: number) =>
    typeof unthrottledSleep === "function"
      ? unthrottledSleep(ms)
      : new Promise<void>((resolve) => setTimeout(resolve, ms));

  function isLoginRequired(): boolean {
    if (/\/login|\/account\/login|\/register/i.test(location.href)) return true;
    const loginBtn = document.querySelector('a#login-button, a[href*="/login"], shreddit-login-button');
    const composer = document.querySelector("faceplate-form-section, shreddit-composer, faceplate-textarea-input");
    return Boolean(loginBtn && !composer);
  }

  function isAccountSuspendedOrBlocked(): string | null {
    const text = (document.body?.innerText || "").slice(0, 6000);
    if (
      /(account has been permanently suspended|your account is suspended|permanently banned from reddit)/i.test(text)
    ) {
      return "account_suspended";
    }
    if (/(you are doing that too much|rate limit exceeded|try again in \d+ minute)/i.test(text)) {
      return "rate_limited";
    }
    if (/(complete the captcha|verify you are human|prove you're human)/i.test(text)) {
      return "captcha_required";
    }
    return null;
  }

  function waitForElement(selector: string, timeout = 12000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const element = document.querySelector(selector);
      if (element) {
        resolve(element);
        return;
      }
      const observer = new MutationObserver(() => {
        const found = document.querySelector(selector);
        if (found) {
          resolve(found);
          observer.disconnect();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Element with selector "${selector}" not found within ${timeout}ms`));
      }, timeout);
    });
  }

  function normalizeSubreddit(raw?: unknown): string {
    return typeof raw === "string"
      ? raw
          .trim()
          .replace(/^https?:\/\/(?:www\.|old\.|new\.)?reddit\.com\/r\//i, "")
          .replace(/^\/?r\//i, "")
          .replace(/\/.*$/, "")
          .trim()
      : "";
  }

  function dataUrlToFile(dataUrl: string, fallbackName: string, fallbackType: string): File | null {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(dataUrl);
    if (!match) return null;
    const mime = (match[1] || fallbackType || "image/jpeg").trim();
    const isBase64 = Boolean(match[2]);
    const payload = match[3] || "";
    try {
      let bytes: Uint8Array;
      if (isBase64) {
        const binary = atob(payload);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      } else {
        bytes = new TextEncoder().encode(decodeURIComponent(payload));
      }
      if (bytes.byteLength === 0) return null;
      return new File([bytes], fallbackName, { type: mime });
    } catch {
      return null;
    }
  }

  async function readMediaFile(fileData: FileData): Promise<File> {
    if (fileData.url?.startsWith("data:")) {
      const converted = dataUrlToFile(fileData.url, fileData.name || "media.jpg", fileData.type || "image/jpeg");
      if (converted) return converted;
      throw new Error("Invalid data URI for Reddit media attachment");
    }
    const reader = (
      window as unknown as {
        __ppReadBridgeFile?: (
          item: { url?: string; originUrl?: string; name?: string; type?: string },
          name: string,
          type: string,
        ) => Promise<File | null>;
      }
    ).__ppReadBridgeFile;
    if (typeof reader === "function") {
      const direct = await reader(
        fileData,
        fileData.name || "media.jpg",
        fileData.type || "application/octet-stream",
      ).catch(() => null);
      if (direct) return direct;
    }
    const response = await fetch(fileData.url);
    if (!response.ok) {
      throw new Error(`Failed to fetch media attachment: HTTP ${response.status}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return new File([arrayBuffer], fileData.name || "media", { type: fileData.type || "application/octet-stream" });
  }

  function setInputControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    el.focus();
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function trySelectSubreddit(subreddit: string): Promise<boolean> {
    if (!subreddit) return true;
    const pathMatch = location.pathname.match(/^\/r\/([^/]+)\/submit/i);
    if (pathMatch && pathMatch[1].toLowerCase() === subreddit.toLowerCase()) return true;

    const pickerTrigger =
      document.querySelector<HTMLElement>(
        'button[data-testid="subreddit-picker-button"], shreddit-subreddit-picker, community-picker-button, faceplate-dropdown-menu[name="subreddit"]',
      ) ||
      Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]')).find((el) =>
        /Select a community|Choose a community|选择社区/i.test(
          (el.textContent || el.getAttribute("aria-label") || "").trim(),
        ),
      );
    if (!pickerTrigger) return false;
    pickerTrigger.click();
    await sleep(600);

    const searchInput =
      document.querySelector<HTMLInputElement>(
        'input[placeholder*="Search" i], input[placeholder*="community" i], input[aria-label*="community" i]',
      ) || pickerTrigger.shadowRoot?.querySelector<HTMLInputElement>("input");
    if (searchInput) {
      setInputControlValue(searchInput, subreddit);
      await sleep(700);
    }

    const candidates = Array.from(document.querySelectorAll<HTMLElement>('[role="option"], li, button, a'));
    const match = candidates.find((el) => {
      const txt = (el.textContent || "").trim().toLowerCase();
      return txt === `r/${subreddit.toLowerCase()}` || txt.startsWith(`r/${subreddit.toLowerCase()} `);
    });
    if (match) {
      match.click();
      await sleep(900);
      return true;
    }
    return false;
  }

  async function trySelectFlair(flair: string): Promise<boolean> {
    if (!flair) return true;
    const flairBtn =
      document.querySelector<HTMLElement>(
        'button[data-testid="flair-button"], r-post-flairs-modal button, post-flairs-modal button',
      ) ||
      Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]')).find((el) =>
        /Add flair|Select flair|编辑标签|添加标签/i.test(
          (el.textContent || el.getAttribute("aria-label") || "").trim(),
        ),
      );
    if (!flairBtn) return false;
    flairBtn.click();
    await sleep(600);

    const flairCandidates = Array.from(
      document.querySelectorAll<HTMLElement>('[role="radio"], [role="option"], label, button'),
    );
    const target = flairCandidates.find((el) =>
      (el.textContent || "").trim().toLowerCase().includes(flair.trim().toLowerCase()),
    );
    if (!target) return false;
    target.click();
    await sleep(400);

    const applyBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      /^(Apply|Save|Done|应用|保存)$/i.test((b.textContent || "").trim()),
    );
    applyBtn?.click();
    await sleep(500);
    return true;
  }

  const commentUrlRe = /\/r\/[^/]+\/comments\/[a-z0-9]+/i;

  try {
    await sleep(800);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    const blockReason = isAccountSuspendedOrBlocked();
    if (blockReason) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: blockReason };
    }

    const dynamicData = data.data as DynamicData & {
      platformSettings?: { subreddit?: string; flair?: string; postKind?: "text" | "image" | "link"; url?: string };
      link?: string;
    };
    const { title, content, images, videos } = dynamicData;
    const settings = dynamicData.platformSettings || {};
    const subreddit = normalizeSubreddit(settings.subreddit);
    const flair = typeof settings.flair === "string" ? settings.flair.trim() : "";
    const mediaFiles = [...(images || []), ...(videos || [])];
    const postKind: "text" | "image" | "link" =
      settings.postKind || (mediaFiles.length > 0 ? "image" : settings.url || dynamicData.link ? "link" : "text");
    const linkUrl = (settings.url || dynamicData.link || "").trim();

    await waitForElement("faceplate-form-section, faceplate-textarea-input, shreddit-composer");

    if (subreddit) {
      await trySelectSubreddit(subreddit);
    }

    const modernTitleSection = document.querySelector(
      'faceplate-form-section[name="type"][pattern="TEXT|VIDEO|IMAGE|GALLERY|LINK|CROSSPOST|AMA"]',
    );
    const modernBodySection =
      document.querySelector('faceplate-form-section[name="type"][pattern="TEXT|IMAGE|VIDEO|LINK|AMA"]') ||
      modernTitleSection;
    const modernEditor = modernBodySection
      ?.querySelector('shreddit-composer[name="body"]')
      ?.querySelector('div[contenteditable="true"]') as HTMLDivElement | null;

    // Switch post type tab when needed (Image & Video or Link)
    const tablist = document
      .querySelector("r-post-type-select")
      ?.shadowRoot?.querySelector("div[role='tablist']")
      ?.querySelectorAll("faceplate-tracker");
    if (postKind === "image" && mediaFiles.length > 0 && !modernEditor && tablist && tablist.length > 1) {
      tablist[1].querySelector("button")?.click();
      await sleep(800);
    } else if (postKind === "link" && linkUrl && tablist && tablist.length > 2) {
      tablist[2].querySelector("button")?.click();
      await sleep(800);
    }

    const titleTextarea = (modernTitleSection
      ?.querySelector('post-composer-title[name="title"]')
      ?.shadowRoot?.querySelector("textarea") ||
      document.querySelector("faceplate-textarea-input")?.shadowRoot?.querySelector('textarea[id="innerTextArea"]') ||
      document.querySelector('textarea[name="title"], input[name="title"]')) as
      | HTMLTextAreaElement
      | HTMLInputElement
      | null;
    if (!titleTextarea) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }
    setInputControlValue(titleTextarea, (title || "").slice(0, 300));
    await sleep(300);

    // Optional link field for link posts
    if (postKind === "link" && linkUrl) {
      const linkInput = (document.querySelector('textarea[name="url"], input[name="url"]') ||
        document.querySelector('faceplate-textarea-input[name="url"]')?.shadowRoot?.querySelector("textarea")) as
        | HTMLInputElement
        | HTMLTextAreaElement
        | null;
      if (linkInput) {
        setInputControlValue(linkInput, linkUrl);
        await sleep(300);
      }
    }

    // Upload media attachments (never fetch("data:"), always try __ppReadBridgeFile first)
    if (mediaFiles.length > 0 && modernEditor) {
      modernEditor.focus();
      const mediaPasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: new DataTransfer(),
      });
      for (const fileData of mediaFiles) {
        const file = await readMediaFile(fileData);
        mediaPasteEvent.clipboardData?.items.add(file);
      }
      modernEditor.dispatchEvent(mediaPasteEvent);
      await sleep(1200);
    } else if (mediaFiles.length > 0) {
      const fileInput = document
        .querySelector("r-post-media-input")
        ?.shadowRoot?.querySelector("input") as HTMLInputElement | null;
      if (fileInput) {
        const dataTransfer = new DataTransfer();
        for (const fileData of mediaFiles) {
          const file = await readMediaFile(fileData);
          dataTransfer.items.add(file);
        }
        fileInput.files = dataTransfer.files;
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        fileInput.dispatchEvent(new Event("input", { bubbles: true }));
        await sleep(1200);
      }
    }

    // Fill body content strictly WITHOUT appending #hashtags (Reddit anti-spam compliance)
    if (postKind !== "link" && content) {
      const editors = document.querySelectorAll('div[contenteditable="true"]');
      const editor =
        modernEditor || (editors[2] as HTMLDivElement | undefined) || (editors[0] as HTMLDivElement | undefined);
      if (editor) {
        editor.focus();
        await sleep(500);
        const pasteEvent = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: new DataTransfer(),
        });
        pasteEvent.clipboardData?.setData("text/plain", content);
        editor.dispatchEvent(pasteEvent);
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        editor.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(600);
      }
    }

    if (flair) {
      await trySelectFlair(flair);
    }

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "draft_saved" };
    }

    await sleep(2500);
    const submitHost = document.querySelector("r-post-form-submit-button#submit-post-button");
    const submitButton =
      submitHost?.shadowRoot?.querySelector<HTMLButtonElement>("button") ||
      Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => /^(Post|Submit|发布)$/i.test((b.textContent || "").trim()) && !b.disabled,
      );
    if (!submitButton || submitButton.disabled) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "submit_button_disabled" };
    }

    submitButton.click();

    let confirmed = false;
    let postUrl: string | undefined;
    for (let i = 0; i < 25; i += 1) {
      await sleep(1000);
      const midBlock = isAccountSuspendedOrBlocked();
      if (midBlock) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: midBlock };
      }
      if (commentUrlRe.test(location.pathname)) {
        confirmed = true;
        postUrl = location.href;
        break;
      }
      const commentLink = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/comments/"]')).find((a) =>
        commentUrlRe.test(a.getAttribute("href") || a.href || ""),
      );
      if (commentLink?.href && /post (submitted|published|created)|查看帖子/i.test(document.body?.innerText || "")) {
        confirmed = true;
        postUrl = commentLink.href;
        break;
      }
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      ...(postUrl ? { postpilotUrl: postUrl } : {}),
      postpilotReason: confirmed ? "published_confirmed" : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("Reddit 发布过程中出错:", error);
    const blocked = isAccountSuspendedOrBlocked();
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : blocked || "upload_failed",
    };
  }
}
