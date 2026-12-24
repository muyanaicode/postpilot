import type { DynamicData, FileData, SyncData } from "../common";

export async function DynamicInstagram(data: SyncData) {
  console.log("Instagram 函数被调用");

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({ action: "POSTPILOT_UNTHROTTLED_SLEEP", ms }, () => {
            void chrome.runtime.lastError;
            resolve();
          });
          return;
        }
      } catch {}
      setTimeout(resolve, ms);
    });

  function decodeBase64Bytes(base64: string): Uint8Array<ArrayBuffer> {
    const bin = atob(base64);
    const ab = new ArrayBuffer(bin.length);
    const bytes = new Uint8Array(ab);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function fetchBridgeChunks(url: string): Promise<{ bytes: Blob[]; type: string } | null> {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/v1\/media\/[a-f0-9]{64}/i.test(url)) return null;
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return null;
    const chunkSize = 2 * 1024 * 1024;
    const parts: Blob[] = [];
    let offset = 0;
    let detectedType = "";
    while (true) {
      const chunk = await new Promise<{
        ok?: boolean;
        status?: number;
        total?: number;
        contentType?: string;
        base64?: string;
      } | null>((resolve) => {
        chrome.runtime.sendMessage(
          { action: "POSTPILOT_FETCH_MEDIA_CHUNK", url, start: offset, end: offset + chunkSize - 1 },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve(null);
              return;
            }
            resolve((res as { ok?: boolean }) ?? null);
          },
        );
      });
      if (!chunk?.ok || typeof chunk.base64 !== "string") return null;
      if (chunk.contentType) detectedType = chunk.contentType;
      const bytes = decodeBase64Bytes(chunk.base64);
      if (bytes.byteLength === 0) break;
      parts.push(new Blob([bytes]));
      offset += bytes.byteLength;
      if (typeof chunk.total === "number" && offset >= chunk.total) break;
      if (chunk.status !== 206) break;
    }
    return parts.length > 0 ? { bytes: parts, type: detectedType } : null;
  }

  async function readMediaAsFile(media: FileData): Promise<File | null> {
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
      const streamed = await reader(media, media.name || "media", media.type || "application/octet-stream").catch(
        () => null,
      );
      if (streamed) return streamed;
    }
    const candidates = [media.url, media.originUrl].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
    );
    for (const url of candidates) {
      const streamed = await fetchBridgeChunks(url);
      if (streamed) {
        return new File(streamed.bytes, media.name || "media", { type: media.type || streamed.type });
      }
    }
    for (const url of candidates) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size > 0) {
          return new File([blob], media.name || "media", { type: media.type || blob.type });
        }
      } catch {}
    }
    return null;
  }

  function findCreatePostTrigger(): HTMLElement | null {
    const labels = ["新帖子", "New post", "新貼文", "Create", "创建", "建立"];
    for (const label of labels) {
      const svg = document.querySelector(`svg[aria-label="${label}"]`);
      if (svg) {
        return (svg.closest('a, button, div[role="button"], div[role="link"]') ||
          svg.parentElement) as HTMLElement | null;
      }
    }
    return (
      Array.from(document.querySelectorAll<HTMLElement>('nav a, nav div[role="button"], a[role="link"]')).find((el) => {
        const txt = (el.textContent || "").trim();
        return /^(?:Create|New post|创建|建立|新帖子|新貼文)$/i.test(txt);
      }) || null
    );
  }

  function isLoginRequired(): boolean {
    if (/\/accounts\/login|\/challenge/i.test(location.href)) return true;
    if (findCreatePostTrigger()) return false;
    const hasLoginInput = Boolean(document.querySelector('input[name="username"], input[name="password"]'));
    return hasLoginInput || /Log in to Instagram|登录 Instagram|Sign up/i.test(document.body?.innerText || "");
  }

  function waitForElement(selector: string, timeout = 10000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const element = document.querySelector(selector);
      if (element) {
        resolve(element);
        return;
      }

      const observer = new MutationObserver(() => {
        const element = document.querySelector(selector);
        if (element) {
          resolve(element);
          observer.disconnect();
        }
      });

      observer.observe(document.body, {
        childList: true,
        subtree: true,
      });

      setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Element with selector "${selector}" not found within ${timeout}ms`));
      }, timeout);
    });
  }

  try {
    const payload = data.data as Partial<DynamicData & { video?: FileData }>;
    const title = payload.title || "";
    const content = payload.content || "";
    const tags = Array.isArray(payload.tags) ? payload.tags : [];
    const images = Array.isArray(payload.images) ? payload.images : [];
    const seenVideo = new Set<string>();
    const videos = [
      ...(Array.isArray(payload.videos) ? payload.videos : []),
      ...(payload.video ? [payload.video] : []),
    ].filter((item) => {
      const key = item.originUrl || item.url || item.name;
      if (!key || seenVideo.has(key)) return false;
      seenVideo.add(key);
      return true;
    });

    // 等待页面加载完成并轮询等待 SPA 渲染创建按钮
    await waitForElement("body");
    await sleep(1500);
    let createPostTrigger: HTMLElement | null = null;
    const triggerDeadline = Date.now() + 12_000;
    while (Date.now() < triggerDeadline) {
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      createPostTrigger = findCreatePostTrigger();
      if (createPostTrigger) break;
      await sleep(500);
    }
    if (!createPostTrigger) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }
    createPostTrigger.click();
    await sleep(1000);

    // 查找并点击"帖子"菜单项（若出现 Create 二级菜单）
    const postTypeTrigger =
      document.querySelector('svg[aria-label="帖子"]') ||
      document.querySelector('svg[aria-label="Post"]') ||
      document.querySelector('svg[aria-label="貼文"]');
    if (postTypeTrigger) {
      const clickable = (postTypeTrigger.closest('a, button, div[role="button"], div[role="link"]') ||
        postTypeTrigger) as HTMLElement;
      clickable.click();
      await sleep(1000);
    }

    // 上传媒体文件（图片或视频）
    const mediaFiles = [...images, ...videos];
    if (mediaFiles.length > 0) {
      const inputSelector =
        videos.length > 0
          ? 'div[role="dialog"] input[type="file"][accept*="video"], div[role="dialog"] input[type="file"], input[type="file"]'
          : 'div[role="dialog"] input[type="file"], input[type="file"]';
      const fileInput = (await waitForElement(inputSelector, 12_000).catch(() => null)) as HTMLInputElement | null;
      if (!fileInput) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }

      const dataTransfer = new DataTransfer();
      for (const media of mediaFiles) {
        const file = await readMediaAsFile(media);
        if (!file) {
          return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
        }
        dataTransfer.items.add(file);
      }

      fileInput.files = dataTransfer.files;
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      fileInput.dispatchEvent(new Event("input", { bubbles: true }));

      await sleep(videos.length > 0 ? 5000 : 3000);

      // 若出现 "Video posts are now shared as reels" 提示弹窗，自动点击 OK/确定
      const okBtn = Array.from(document.querySelectorAll<HTMLElement>('div[role="dialog"] button, button')).find((el) =>
        /^(?:OK|确定|好|知道了)$/i.test((el.textContent || "").trim()),
      );
      if (okBtn) {
        okBtn.click();
        await sleep(800);
      }
    }

    // 自适应点击最多 2 次 "Next" / "继续" / "下一步"，直到说明文字编辑器出现
    const findCaptionEditor = (): HTMLElement | null => {
      const scope =
        document.querySelector('div[aria-label="创建新帖子"][role="dialog"]') ||
        document.querySelector('div[aria-label="建立新貼文"][role="dialog"]') ||
        document.querySelector('div[aria-label="Create new post"][role="dialog"]') ||
        document.querySelector('div[role="dialog"]') ||
        document;
      const captionEditors = Array.from(
        scope.querySelectorAll<HTMLElement>(
          'div[contenteditable="true"][role="textbox"][data-lexical-editor="true"], div[contenteditable="true"][role="textbox"], div[aria-label*="caption"], div[aria-label*="说明文字"], div[aria-label*="說明文字"], textarea[aria-label*="caption"]',
        ),
      );
      return (
        captionEditors.find((el) => {
          const placeholder = el.getAttribute("aria-placeholder") || el.getAttribute("aria-label") || "";
          return (
            placeholder.includes("输入配文") ||
            placeholder.includes("输入说明文字") ||
            placeholder.includes("撰寫說明文字") ||
            /write a caption|caption/i.test(placeholder)
          );
        }) ??
        captionEditors[captionEditors.length - 1] ??
        null
      );
    };

    const findNextButton = (): HTMLElement | null => {
      const scope = document.querySelector('div[role="dialog"]') || document;
      return (
        Array.from(scope.querySelectorAll<HTMLElement>('div[role="button"][tabindex="0"], button')).find((el) =>
          /^(?:继续|下一步|Next)$/i.test((el.textContent || "").trim()),
        ) || null
      );
    };

    let captionEditor: HTMLElement | null = null;
    for (let step = 0; step < 3; step += 1) {
      captionEditor = findCaptionEditor();
      if (captionEditor) break;
      let nextBtn: HTMLElement | null = null;
      const nextDeadline = Date.now() + 12_000;
      while (Date.now() < nextDeadline) {
        captionEditor = findCaptionEditor();
        if (captionEditor) break;
        const okBtn = Array.from(document.querySelectorAll<HTMLElement>('div[role="dialog"] button, button')).find(
          (el) => /^(?:OK|确定|好|知道了)$/i.test((el.textContent || "").trim()),
        );
        if (okBtn) {
          okBtn.click();
          await sleep(600);
        }
        nextBtn = findNextButton();
        if (nextBtn) break;
        await sleep(500);
      }
      if (captionEditor) break;
      if (!nextBtn) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }
      nextBtn.click();
      await sleep(2500);
    }

    if (!captionEditor) {
      captionEditor = findCaptionEditor();
    }
    if (!captionEditor) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "composer_not_found" };
    }

    captionEditor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    const tagSuffix = tags.length ? ` ${tags.map((t) => `#${t}`).join(" ")}` : "";
    const captionContent = `${title ? `${title}\n` : ""}${content}${tagSuffix}`;
    pasteEvent.clipboardData?.setData("text/plain", captionContent);
    captionEditor.dispatchEvent(pasteEvent);

    await sleep(2000);
    captionEditor.blur();

    if (!data.isAutoPublish) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    // 等待分享按钮可用（最长 90s）
    let shareButton: HTMLElement | undefined;
    const shareDeadline = Date.now() + 90_000;
    while (Date.now() < shareDeadline) {
      const createPostDialog =
        document.querySelector('div[aria-label="创建新帖子"][role="dialog"]') ||
        document.querySelector('div[aria-label="建立新貼文"][role="dialog"]') ||
        document.querySelector('div[aria-label="Create new post"][role="dialog"]') ||
        document.querySelector('div[role="dialog"]');
      const shareScope: ParentNode = createPostDialog ?? document;
      shareButton = Array.from(shareScope.querySelectorAll('div[role="button"][tabindex="0"], button')).find(
        (el) =>
          /^(?:分享|Share)$/i.test((el.textContent || "").trim()) &&
          el.getAttribute("aria-disabled") !== "true" &&
          !(el as HTMLButtonElement).disabled,
      ) as HTMLElement | undefined;
      if (shareButton) break;
      await sleep(1500);
    }

    if (!shareButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    const existingLinks = new Set(
      Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/reel/"], a[href*="/p/"]')).map((a) => a.href),
    );
    shareButton.click();
    let confirmed = false;
    let postpilotUrl: string | undefined;
    for (let i = 0; i < 45; i++) {
      await sleep(1000);
      const dialogText = Array.from(document.querySelectorAll<HTMLElement>('div[role="dialog"], [role="alert"]'))
        .map((n) => n.textContent || "")
        .join(" ");
      const txt = `${dialogText}\n${document.body?.innerText || ""}`;
      if (
        /Your reel has been shared|Your post has been shared|Reel shared|Post shared|帖子已分享|已分享|已发布/i.test(
          txt,
        )
      ) {
        const newLink = Array.from(
          document.querySelectorAll<HTMLAnchorElement>('a[href*="/reel/"], a[href*="/p/"]'),
        ).find((a) => !existingLinks.has(a.href));
        postpilotUrl = newLink?.href;
        confirmed = true;
        break;
      }
    }
    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      ...(postpilotUrl ? { postpilotUrl } : {}),
      postpilotReason: confirmed ? "published_confirmed" : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("InstagramDynamic 发布过程中出错:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
