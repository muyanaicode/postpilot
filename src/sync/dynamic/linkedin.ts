import type { DynamicData, FileData, SyncData } from "../common";

// 只能图片或视频，不能同时上传
export async function DynamicLinkedin(data: SyncData) {
  console.log("LinkedIn 函数被调用");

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

  async function readMediaAsFile(media: FileData, fallbackName: string, fallbackType: string): Promise<File | null> {
    const targetName = media.name || fallbackName;
    const targetType = media.type || fallbackType;
    const candidates = [media.url, media.originUrl].filter(
      (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
    );
    for (const url of candidates) {
      const streamed = await fetchBridgeChunks(url);
      if (streamed) {
        return new File(streamed.bytes, targetName, { type: targetType || streamed.type });
      }
    }
    for (const url of candidates) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size > 0) {
          return new File([blob], targetName, { type: targetType || blob.type });
        }
      } catch {}
    }
    return null;
  }

  function isLoginRequired(): boolean {
    if (/\/login|\/uas\/login|\/checkpoint|\/authwall/i.test(location.href)) return true;
    const hasComposerOrFeed = Boolean(
      document.querySelector(
        'div.tiptap.ProseMirror[contenteditable="true"], div[role="textbox"][contenteditable="true"], div[componentkey="draft-text-replaceable-component"], div.share-box-feed-entry__top-bar',
      ),
    );
    if (hasComposerOrFeed) return false;
    const text = document.body?.innerText || "";
    return /Sign in|Join now|登录领英|加入领英|Security Verification/i.test(text);
  }

  function findComposerRootAndEditor(): { root: Document | ShadowRoot; editor: HTMLDivElement } | null {
    const editorSelectors = [
      'div.tiptap.ProseMirror[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
    ];
    for (const sel of editorSelectors) {
      const el = document.querySelector<HTMLDivElement>(sel);
      if (el) return { root: document, editor: el };
    }
    const outlet = document.querySelector("div#interop-outlet") as HTMLElement | null;
    if (outlet?.shadowRoot) {
      for (const sel of editorSelectors) {
        const el = outlet.shadowRoot.querySelector<HTMLDivElement>(sel);
        if (el) return { root: outlet.shadowRoot, editor: el };
      }
    }
    return null;
  }

  function isButtonEnabled(btn: HTMLButtonElement | null | undefined): btn is HTMLButtonElement {
    return Boolean(btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true");
  }

  function findLinkedInPostButton(root: Document | ShadowRoot): HTMLButtonElement | null {
    const scopes: Array<Document | ShadowRoot> = root === document ? [document] : [root, document];
    for (const scope of scopes) {
      const primary = scope.querySelector<HTMLButtonElement>("button.share-actions__primary-action");
      if (isButtonEnabled(primary)) return primary;
      const byText = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find((btn) => {
        const txt = btn.textContent?.trim() || "";
        return /^(Post|发布|發佈)$/i.test(txt) && isButtonEnabled(btn);
      });
      if (byText) return byText;
    }
    return null;
  }

  async function findOrTriggerFileInput(root: Document | ShadowRoot): Promise<HTMLInputElement | null> {
    const existing =
      root.querySelector<HTMLInputElement>('input[type="file"]') ||
      document.querySelector<HTMLInputElement>('input[type="file"]');
    if (existing) return existing;

    const scopes: Array<Document | ShadowRoot> = root === document ? [document] : [root, document];
    let mediaBtn: HTMLElement | null = null;
    for (const scope of scopes) {
      mediaBtn =
        scope.querySelector<HTMLElement>(
          'button[aria-label="Media"], button[aria-label="媒体"], button[aria-label*="Add media" i], button[aria-label*="Add a photo" i], button[aria-label*="Add a video" i], button[aria-label*="添加媒体"]',
        ) ||
        Array.from(scope.querySelectorAll<HTMLElement>("button")).find((btn) => {
          const label = (btn.getAttribute("aria-label") || btn.textContent || "").trim();
          return /^(Media|媒体|Add media|Add a video|Add a photo)$/i.test(label);
        }) ||
        null;
      if (mediaBtn) break;
    }
    if (!mediaBtn) return null;

    let capturedInput: HTMLInputElement | null = null;
    const origClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function (this: HTMLInputElement) {
      if (this.type === "file") {
        capturedInput = this;
        return;
      }
      return origClick.apply(this);
    };
    try {
      mediaBtn.click();
      for (let i = 0; i < 15; i += 1) {
        if (capturedInput) break;
        const found =
          root.querySelector<HTMLInputElement>('input[type="file"]') ||
          document.querySelector<HTMLInputElement>('input[type="file"]');
        if (found) {
          capturedInput = found;
          break;
        }
        await sleep(200);
      }
    } finally {
      HTMLInputElement.prototype.click = origClick;
    }
    return capturedInput;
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
        reject(new Error(`元素未找到 "${selector}" 在 ${timeout}ms 内`));
      }, timeout);
    });
  }

  // 与 waitForElement 相同,但在指定 root（如 Shadow DOM 的 shadowRoot）内查找
  function waitForElementInRoot(selector: string, root: Document | ShadowRoot, timeout = 10000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const existing = root.querySelector(selector);
      if (existing) {
        resolve(existing);
        return;
      }

      const observer = new MutationObserver(() => {
        const element = root.querySelector(selector);
        if (element) {
          resolve(element);
          observer.disconnect();
        }
      });

      observer.observe(root, {
        childList: true,
        subtree: true,
      });

      setTimeout(() => {
        observer.disconnect();
        reject(new Error(`元素未找到 "${selector}" 在 ${timeout}ms 内`));
      }, timeout);
    });
  }

  try {
    const { title, content, images, videos } = data.data as DynamicData;

    await sleep(1500);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    // LinkedIn 2026: /feed/?shareActive=true redirects straight to /sharing/compose with a TipTap editor.
    // Wait briefly for direct composer; if still on feed, click the "Start a post" trigger.
    let composer = findComposerRootAndEditor();
    const waitDirectDeadline = Date.now() + 8_000;
    while (!composer && Date.now() < waitDirectDeadline) {
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      composer = findComposerRootAndEditor();
      if (composer) break;
      await sleep(400);
    }

    if (!composer) {
      const triggerButton = (document.querySelector("div[componentkey='draft-text-replaceable-component']") ||
        document.querySelector("button.share-box-feed-entry__trigger") ||
        document.querySelector("div.share-box-feed-entry__top-bar > button") ||
        Array.from(document.querySelectorAll<HTMLElement>("button, div[role='button']")).find((el) =>
          /^(Start a post|开始发帖|發起貼文)$/i.test(el.textContent?.trim() || ""),
        )) as HTMLElement | null;
      if (triggerButton) {
        triggerButton.click();
        const afterTriggerDeadline = Date.now() + 12_000;
        while (!composer && Date.now() < afterTriggerDeadline) {
          composer = findComposerRootAndEditor();
          if (composer) break;
          await sleep(400);
        }
      }
    }

    if (!composer) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "composer_not_found",
      };
    }

    const { root, editor } = composer;
    await sleep(500);

    // 非破坏性保护：若已有草稿内容则不覆盖
    if (editor.textContent?.trim()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "existing_draft_detected" };
    }
    editor.focus();
    const textContent = title ? `${title}\n${content}` : content || "";
    const inserted = document.execCommand("insertText", false, textContent);
    if (!inserted || !editor.textContent?.trim()) {
      editor.textContent = textContent;
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: textContent }));
    }
    editor.dispatchEvent(new Event("change", { bubbles: true }));

    await sleep(500);

    // 处理图片和视频上传
    const mediaFiles = [...(images || []), ...(videos || [])].slice(0, 8);
    if (mediaFiles.length > 0) {
      const dataTransfer = new DataTransfer();
      for (const fileData of mediaFiles) {
        try {
          const file = await readMediaAsFile(
            fileData,
            fileData.name || "media",
            fileData.type || "application/octet-stream",
          );
          if (file) dataTransfer.items.add(file);
        } catch (error) {
          console.error("获取文件失败:", error);
        }
      }

      if (dataTransfer.files.length === 0) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
      }

      const fileInput = await findOrTriggerFileInput(root);
      if (fileInput) {
        fileInput.files = dataTransfer.files;
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        fileInput.dispatchEvent(new Event("input", { bubbles: true }));
        await sleep(2500);
        // Media preview modal on LinkedIn requires clicking "Next" / "Done" before returning to main composer
        for (let step = 0; step < 3; step += 1) {
          const scopes: Array<Document | ShadowRoot> = root === document ? [document] : [root, document];
          let nextBtn: HTMLButtonElement | null = null;
          for (const scope of scopes) {
            nextBtn =
              Array.from(
                scope.querySelectorAll<HTMLButtonElement>("button.share-box-footer__primary-btn, button"),
              ).find(
                (btn) => /^(Next|Done|下一步|完成)$/i.test(btn.textContent?.trim() || "") && isButtonEnabled(btn),
              ) || null;
            if (nextBtn) break;
          }
          if (!nextBtn) break;
          nextBtn.click();
          await sleep(1200);
        }
      } else {
        const pasteEvent = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dataTransfer,
        });
        editor.dispatchEvent(pasteEvent);
      }
      console.debug("文件上传操作完成");
    }

    // 等待媒体上传与处理完成
    await sleep(3000);

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    let sendButton: HTMLButtonElement | null = null;
    const readyDeadline = Date.now() + 120_000;
    while (Date.now() < readyDeadline) {
      const candidate = findLinkedInPostButton(root);
      if (candidate) {
        sendButton = candidate;
        break;
      }
      await sleep(1500);
    }

    if (!sendButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_button_disabled" };
    }

    console.debug("自动发布：点击发布按钮");
    sendButton.click();

    let confirmed = false;
    const startedHref = location.href;
    for (let i = 0; i < 20; i++) {
      await sleep(1000);
      const stillOpen = Boolean(findComposerRootAndEditor());
      const toastText = document.body?.innerText || "";
      const leftCompose = startedHref.includes("/sharing/compose") && !location.href.includes("/sharing/compose");
      if (!stillOpen || leftCompose || /Post successful|View post|帖子已发布|发布成功/i.test(toastText)) {
        confirmed = true;
        break;
      }
    }
    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      ...(confirmed ? { postpilotUrl: location.href } : {}),
      postpilotReason: confirmed ? "published_confirmed" : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("LinkedIn 发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
