import type { DynamicData, FileData, SyncData, VideoData } from "../common";

export async function DynamicX(data: SyncData) {
  const payload = data.data as DynamicData | VideoData;
  const { title, content, tags } = payload;
  const images = "images" in payload ? payload.images : [];
  const videos = "video" in payload ? (payload.video ? [payload.video] : []) : payload.videos || [];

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
      const direct = await reader(media, media.name || "media", media.type || "").catch(() => null);
      if (direct) return direct;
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

  const COMPOSER_EDITOR_SELECTOR = [
    '[data-testid="tweetTextarea_0"][contenteditable="true"]',
    'textarea[data-testid="tweetTextarea_0"]',
    'textarea[placeholder*="有什么新鲜事"]',
    'textarea[placeholder*="有什麼新鮮事"]',
    'textarea[placeholder*="What is happening"]',
    'textarea[placeholder*="What\'s happening"]',
    'textarea[aria-label*="Post text"]',
    'textarea[aria-label*="发帖"]',
  ].join(", ");

  function findComposerEditor(scope: Document | Element | null): HTMLElement | null {
    if (!scope) return null;
    const matched = scope.querySelector(COMPOSER_EDITOR_SELECTOR);
    if (matched instanceof HTMLElement) return matched;
    return null;
  }

  function isLoginRequired(): boolean {
    if (/\/i\/flow\/login|\/login(?:[/?#]|$)/i.test(location.href)) return true;
    const hasEditor = Boolean(findComposerEditor(document));
    if (hasEditor) return false;
    const hasLoginBtn = Boolean(
      document.querySelector('[data-testid="loginButton"], a[href="/login"], a[href*="/i/flow/login"]'),
    );
    const txt = document.body?.innerText || "";
    return hasLoginBtn || /Happening now|Sign in to X|登录 X|登录或注册|Create account/i.test(txt);
  }

  function getComposerRoot(): Document | Element | null {
    const dialog = document.querySelector('[role="dialog"]');
    if (dialog && findComposerEditor(dialog)) return dialog;
    return document;
  }
  // 辅助函数：等待元素出现
  function waitForElement(selector: string, timeout = 30_000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const element = getComposerRoot()?.querySelector(selector);
      if (element) {
        resolve(element);
        return;
      }

      const observer = new MutationObserver(() => {
        const element = getComposerRoot()?.querySelector(selector);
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
    await sleep(1500);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    // 等待编辑器元素出现（同时兼容传统 DraftJS contenteditable 与 X 2026 原生 textarea）
    const editorFound = await waitForElement(COMPOSER_EDITOR_SELECTOR, 15_000).catch(() => null);
    if (!editorFound) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }
    await sleep(1000);

    // 获取编辑器元素
    const root = getComposerRoot();
    const editor = findComposerEditor(root);
    if (!editor) {
      throw new Error("Active composer is not ready; no content was changed.");
    }

    // 聚焦编辑器并检查是否已有未清内容
    const existingText =
      editor instanceof HTMLTextAreaElement ? editor.value.trim() : (editor.textContent ?? "").trim();
    if (existingText) throw new Error("Existing editor content detected; no content was changed.");
    editor.focus();

    // 组装文案（X 上 tag 直接用空格隔开的 #tag，无尾巴）
    const tagSuffix = tags?.length ? ` ${tags.map((t) => `#${t}`).join(" ")}` : "";
    const combinedText = `${title ? `${title}\n` : ""}${content || ""}${tagSuffix}`;
    const normalizeText = (value: string) => value.replace(/\s+/g, " ").trim();

    if (editor instanceof HTMLTextAreaElement) {
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (nativeSetter) {
        nativeSetter.call(editor, combinedText);
      } else {
        editor.value = combinedText;
      }
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: combinedText }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (normalizeText(editor.value) !== normalizeText(combinedText)) {
        throw new Error("Composer textarea input could not be confirmed; publication was stopped.");
      }
    } else {
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: new DataTransfer(),
      });
      pasteEvent.clipboardData!.setData("text/plain", combinedText);
      editor.dispatchEvent(pasteEvent);
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (normalizeText(editor.innerText ?? editor.textContent ?? "") !== normalizeText(combinedText)) {
        throw new Error("Composer input could not be confirmed; publication was stopped.");
      }
    }

    // 处理媒体上传（图片和视频）
    const mediaFiles = [...(images || []), ...(videos || [])];
    const expectedMedia = Math.min(mediaFiles.length, 4);
    if (mediaFiles.length > 0) {
      // 查找文件输入元素
      const fileInput = root.querySelector('input[type="file"]') as HTMLInputElement;
      if (!fileInput) {
        throw new Error("Active composer media input is unavailable.");
      }

      // 创建数据传输对象
      const dataTransfer = new DataTransfer();

      // 上传文件（最多4个）
      for (let i = 0; i < mediaFiles.length; i++) {
        if (i >= 4) {
          console.debug("X 最多支持 4 张 ，跳过");
          break;
        }

        const fileInfo = mediaFiles[i];
        console.debug("try upload file", fileInfo);

        // 获取文件内容
        const file = await readMediaAsFile(fileInfo);
        if (!file) {
          return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
        }
        dataTransfer.items.add(file);
      }

      // 设置文件并触发事件
      fileInput.files = dataTransfer.files;

      // 触发change事件
      const changeEvent = new Event("change", { bubbles: true });
      fileInput.dispatchEvent(changeEvent);

      // 触发input事件
      const inputEvent = new Event("input", { bubbles: true });
      fileInput.dispatchEvent(inputEvent);

      console.debug("文件上传操作完成");
    }

    // 自动发布前核对媒体确实已经附着；只看到文件输入完成不等于媒体可用。
    // 注意：DynamicX 会被 chrome.scripting.executeScript 序列化注入页面执行，
    // 所有辅助函数必须内联在本函数体内，禁止依赖外部运行时导入。
    const countAttachedMedia = (scope: Document | Element | null): number => {
      if (!scope) return 0;
      const legacyCount = new Set([
        ...scope.querySelectorAll(
          '[data-testid="attachments"] img, [data-testid="attachments"] video, [data-testid="videoPlayer"], [data-testid="attachments"] [aria-label="Media"]',
        ),
      ]).size;
      // X 2026 移除了大部分 data-testid；附件预览使用 blob: URL，不会误匹配头像等 https://pbs.twimg.com 图片。
      const blobMediaCount = new Set([...scope.querySelectorAll('video[src^="blob:"], img[src^="blob:"]')]).size;
      const sourceBlobCount = new Set([...scope.querySelectorAll('video source[src^="blob:"], video[poster^="blob:"]')])
        .size;
      const removeBtnCount = Array.from(scope.querySelectorAll<HTMLButtonElement>("button[aria-label]")).filter((btn) =>
        /^(?:Remove\s+\S+|(?:移除|删除|刪除|削除|제거)\s*\S+)/i.test((btn.getAttribute("aria-label") ?? "").trim()),
      ).length;
      return Math.max(legacyCount, blobMediaCount, sourceBlobCount, removeBtnCount);
    };

    const hasPendingMediaUpload = (scope: Document | Element | null): boolean => {
      if (!scope) return false;
      // 注意：X 2026 的字数圆环进度条使用 [role="progressbar"] 且有文字时常驻存在；
      // 媒体上传/转码进度条使用原生 <progress> 元素、uploading/processing aria-label 与 SVG 圆环 stroke-dashoffset。
      if (scope.querySelector("progress")) return true;
      if (
        Array.from(scope.querySelectorAll("[aria-label]")).some((el) =>
          /正在上传|正在处理|上傳中|處理中|uploading|processing media/i.test(el.getAttribute("aria-label") ?? ""),
        )
      ) {
        return true;
      }
      const uploadCircles = Array.from(scope.querySelectorAll('svg circle[stroke-dasharray="100"]'));
      return uploadCircles.some((circle) => {
        if (typeof circle.closest === "function" && circle.closest('[role="progressbar"]')) return false;
        const offsetRaw = circle.getAttribute("stroke-dashoffset");
        if (offsetRaw === null) return false;
        const offset = Number.parseFloat(offsetRaw);
        return Number.isFinite(offset) && offset > 0;
      });
    };

    if (expectedMedia > 0) {
      let attached = 0;
      for (let attempt = 0; attempt < 90; attempt += 1) {
        attached = countAttachedMedia(root);
        if (attached >= expectedMedia) break;
        await sleep(1000);
      }
      if (attached < expectedMedia) {
        console.debug(`X media attached ${attached}/${expectedMedia}; skipping auto-publish`);
        return { postpilotPrepared: true, postpilotReason: "media-unconfirmed" };
      }
    }

    // 判断是否自动发布
    if (!data.isAutoPublish) return { postpilotPrepared: true };

    // X 在视频上传/处理期间通过 disabled/aria-disabled 或 progress 元素阻止发布。
    // 轮询到上传/转码结束且按钮连续两次可用后再点击，避免大文件还没处理完就点。
    const isEnabledButton = (button: HTMLButtonElement) =>
      button.getAttribute("aria-disabled") !== "true" && !button.disabled;

    const findPostButton = () => {
      if (hasPendingMediaUpload(root)) return undefined;
      const byTestId = Array.from(
        root.querySelectorAll<HTMLButtonElement>('[data-testid="tweetButtonInline"], [data-testid="tweetButton"]'),
      ).find(isEnabledButton);
      if (byTestId) return byTestId;
      const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).filter(isEnabledButton);
      const exactMatch = buttons.find((button) => /^(?:发帖|发布|發佈|Post)$/i.test((button.textContent ?? "").trim()));
      if (exactMatch) return exactMatch;
      return buttons.find(
        (button) =>
          button.textContent?.includes("发帖") ||
          button.textContent?.includes("Post") ||
          button.textContent?.includes("發佈"),
      );
    };

    let readyChecks = 0;
    let publishButton: HTMLButtonElement | undefined;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      publishButton = findPostButton();
      if (publishButton) {
        readyChecks += 1;
        if (readyChecks >= 2) break;
      } else {
        readyChecks = 0;
      }
      await sleep(2000);
    }

    if (!publishButton || readyChecks < 2) {
      console.debug("X post button did not become ready");
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    const startedPath = location.pathname;
    const startedInDialog = Boolean(document.querySelector('[role="dialog"]'));
    publishButton.click();
    // Only a platform-side signal counts as published. The old check looked for
    // the composer textarea, but X's home page also has an inline composer, so
    // that signal both false-positived and false-negatived. On /home the path
    // does not change, so a toast/status signal is required there.
    let published = false;
    let postpilotUrl: string | undefined;
    const statusPathRe = /^\/[^/]+\/status\/\d+/;
    const sentToastRe =
      /your post was sent|post was sent|was sent|帖子已发送|帖子已發送|已发送|已發送|發佈成功|发布成功/i;
    const rejectAlertRe = /无法|失败|超出|限制|error|failed|rate limit|duplicate|too long/i;
    const maxConfirmAttempts = expectedMedia > 0 ? 45 : 30;
    for (let attempt = 0; attempt < maxConfirmAttempts; attempt += 1) {
      const alertNodes = Array.from(document.querySelectorAll('[role="alert"]'));
      const alertText = alertNodes.map((n) => n.textContent ?? "").join(" ");
      const hasErrorAlert = rejectAlertRe.test(alertText) && !sentToastRe.test(alertText);
      if (hasErrorAlert) {
        console.debug("X publish rejected by platform alert:", alertText.slice(0, 120));
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_rejected" };
      }
      const noticeNodes = Array.from(
        document.querySelectorAll('[data-testid="toast"], [role="status"], [role="alert"]'),
      );
      const noticeText = noticeNodes.map((n) => n.textContent ?? "").join(" ");
      const statusLink = noticeNodes
        .map((n) => n.querySelector('a[href*="/status/"]'))
        .find((el): el is HTMLAnchorElement => el instanceof HTMLAnchorElement);
      const changedToHome =
        startedPath.startsWith("/compose/") && (location.pathname === "/home" || statusPathRe.test(location.pathname));
      const dialogClosedAfterSubmit =
        startedInDialog &&
        attempt >= 2 &&
        !document.querySelector('[role="dialog"]') &&
        !hasErrorAlert &&
        (location.pathname === "/home" || statusPathRe.test(location.pathname));
      if (changedToHome || dialogClosedAfterSubmit || sentToastRe.test(noticeText)) {
        published = true;
        if (statusPathRe.test(location.pathname)) {
          postpilotUrl = location.href;
        } else if (statusLink?.getAttribute("href")) {
          try {
            postpilotUrl = new URL(statusLink.getAttribute("href")!, location.origin).toString();
          } catch {}
        }
        break;
      }
      await sleep(1000);
    }
    if (!published) {
      console.debug("X publish outcome was not confirmed; leaving the target for review");
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
    }
    return {
      postpilotPrepared: true,
      postpilotPublished: true,
      ...(postpilotUrl ? { postpilotUrl } : {}),
      postpilotReason: "published_confirmed",
    };
  } catch (error) {
    console.error("X 发布过程中出错:", error);
    return {
      postpilotPrepared: false,
      postpilotPublished: false,
      postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
    };
  }
}
