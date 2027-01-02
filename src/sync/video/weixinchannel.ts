import type { FileData, SyncData, VideoData } from "../common";

export async function VideoWeiXinChannel(data: SyncData) {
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

  function cleanShortTitleClause(raw: string): string {
    let cleaned = raw
      .replace(/(\d+)\.(\d+)\s*[%％]/g, "百分之$1点$2")
      .replace(/(\d+)\s*[%％]/g, "百分之$1")
      .replace(/(\d+)\.(\d+)/g, "$1点$2")
      .replace(/(?:°C|℃)/g, "度")
      .replace(/[^\u4e00-\u9fffA-Za-z0-9 ]+/g, " ")
      .replace(/([\u4e00-\u9fff])\s+/g, "$1")
      .replace(/\s+([\u4e00-\u9fff])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if ([...cleaned].length > 16) {
      cleaned = [...cleaned].slice(0, 16).join("").trim();
    }
    return cleaned;
  }

  function sanitizeShortTitle(raw: string, fallbackBody?: string): string {
    const cleaned = cleanShortTitleClause(raw);
    if ([...cleaned].length >= 6) return cleaned;
    if (fallbackBody) {
      const firstLine = fallbackBody
        .replace(/#[^\s#]+/g, " ")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      if (firstLine) {
        const fromFallback = cleanShortTitleClause(firstLine);
        if ([...fromFallback].length >= 6) return fromFallback;
      }
    }
    return "";
  }

  function decodeBase64Bytes(base64: string): Uint8Array {
    const fromB64 = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
    if (typeof fromB64 === "function") {
      return fromB64.call(Uint8Array, base64);
    }
    const bin = atob(base64);
    const ab = new ArrayBuffer(bin.length);
    const bytes = new Uint8Array(ab);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function fetchBridgeChunks(url: string): Promise<{ bytes: Blob[]; type: string } | null> {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/v1\/media\/[a-f0-9]{64}/i.test(url)) return null;
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return null;
    const chunkSize = 4 * 1024 * 1024;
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
      const direct = await reader(media, targetName, targetType).catch(() => null);
      if (direct) return direct;
    }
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

  function formatDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${year}-${month}-${day} ${hours}:${minutes}`;
  }

  function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    element.focus();
    if (setter) setter.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function stripDuplicateTags(text: string, tagList?: string[]): string {
    if (!tagList?.length || !text) return text;
    let cleaned = text;
    for (const raw of tagList) {
      const tag = raw.replace(/^#+|#+$/g, "").trim();
      if (!tag) continue;
      const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      cleaned = cleaned.replace(new RegExp(`(?:^|\\s)#${escaped}(?=\\s|$)`, "g"), " ");
    }
    return cleaned
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function getRoot(): Document | ShadowRoot {
    const wujieApp = document.querySelector("wujie-app");
    return wujieApp?.shadowRoot || document;
  }

  function isVisible(el: Element | null): el is HTMLElement {
    if (!el || !(el instanceof HTMLElement)) return false;
    const win = el.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function getVisibleRootText(root: Document | ShadowRoot): string {
    const body = root === document ? document.body : (root.querySelector("body") as HTMLElement | null);
    if (body) return body.innerText || "";
    const parts: string[] = [];
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("div, span, p, button, h1, h2, h3, a"))) {
      if (el.closest("style, script")) continue;
      if (el.children.length === 0 && isVisible(el)) {
        const t = el.textContent?.trim();
        if (t) parts.push(t);
      }
    }
    return parts.join("\n");
  }

  function getVisibleDialogsText(root: Document | ShadowRoot): string {
    const parts: string[] = [];
    for (const dlg of Array.from(
      root.querySelectorAll<HTMLElement>(
        ".weui-desktop-dialog__wrp, .finder-dialog, .weui-desktop-toast, .finder-toast, [role='dialog']",
      ),
    )) {
      if (!isVisible(dlg)) continue;
      const t = (dlg.innerText || dlg.textContent || "").trim();
      if (t) parts.push(t);
    }
    return parts.join("\n");
  }

  function isWeuiDisabled(btn: HTMLButtonElement | null | undefined): boolean {
    if (!btn) return true;
    return (
      btn.disabled ||
      btn.classList.contains("weui-btn_disabled") ||
      btn.classList.contains("weui-desktop-btn_disabled") ||
      btn.getAttribute("aria-disabled") === "true"
    );
  }

  function hasShortTitleValidationError(root: Document | ShadowRoot): boolean {
    const visibleText = `${document.body?.innerText || ""}\n${getVisibleRootText(root)}`;
    return /标题包含特殊字符|符号仅支持|短标题.{0,8}字数|字数建议6-16/.test(visibleText);
  }

  function isLoginRequired(): boolean {
    if (/\/login(?:\.html|[/?#]|$)/i.test(location.href)) return true;
    const root = getRoot();
    const hasComposer = Boolean(
      root.querySelector('input[type="file"], div[data-placeholder="添加描述"], div.post-edit-wrap'),
    );
    if (hasComposer) return false;
    const visibleText = `${document.body?.innerText || ""}\n${getVisibleRootText(root)}\n${getVisibleDialogsText(root)}`;
    return /微信扫码登录|扫码登录|登录视频号助手|请使用微信扫一扫/.test(visibleText);
  }

  async function waitForElement(selector: string, timeout = 15000): Promise<Element> {
    function findElementInRoot(root: Document | DocumentFragment | ShadowRoot): Element | null {
      const element = root.querySelector(selector);
      if (element) return element;
      const allElements = root.querySelectorAll("*");
      for (const el of allElements) {
        if (el.shadowRoot) {
          const found = findElementInRoot(el.shadowRoot);
          if (found) return found;
        }
      }
      return null;
    }

    function findInWujieApp(): Element | null {
      const wujieApp = document.querySelector("wujie-app");
      if (wujieApp?.shadowRoot) {
        const element = wujieApp.shadowRoot.querySelector(selector);
        if (element) return element;
        return findElementInRoot(wujieApp.shadowRoot);
      }
      return findElementInRoot(document);
    }

    const start = Date.now();
    while (Date.now() - start < timeout) {
      const el = findInWujieApp();
      if (el) return el;
      await sleep(400);
    }
    throw new Error(`Element with selector "${selector}" not found within ${timeout}ms`);
  }

  async function waitForElementOptional(selector: string, timeout = 8000): Promise<Element | null> {
    return waitForElement(selector, timeout).catch(() => null);
  }

  async function uploadVideo(file: File): Promise<boolean> {
    const fileInput = (await waitForElementOptional('input[type="file"]', 12000)) as HTMLInputElement | null;
    if (!fileInput) return false;

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  async function setScheduledPublishTime(
    scheduledPublishTime: number,
    root: Document | ShadowRoot = document,
  ): Promise<void> {
    try {
      const matchScheduled = (el: Element) => {
        const t = el.textContent?.trim() || "";
        return t === "定时" || t === "定时发表";
      };
      const scheduledLabel = Array.from(root.querySelectorAll<HTMLElement>("label")).find(matchScheduled);
      if (scheduledLabel) {
        const ownRadio = scheduledLabel.querySelector<HTMLElement>('input[type="radio"]');
        (ownRadio || scheduledLabel).click();
        await sleep(700);
      } else {
        const leaf = Array.from(root.querySelectorAll<HTMLElement>("span, div")).find(
          (el) => el.children.length === 0 && matchScheduled(el),
        );
        if (leaf) {
          const ownLabel = leaf.closest("label");
          const ownRadio = ownLabel?.querySelector<HTMLElement>('input[type="radio"]');
          (ownRadio || ownLabel || leaf).click();
          await sleep(700);
        }
      }

      const targetDate = new Date(scheduledPublishTime);
      const pad = (n: number) => String(n).padStart(2, "0");
      const timeStr = `${pad(targetDate.getHours())}:${pad(targetDate.getMinutes())}`;
      const formattedTime = formatDate(targetDate);

      const publishTimeInput = root.querySelector(
        'input[placeholder="请选择发表时间"], input[placeholder*="发表时间"]',
      ) as HTMLInputElement | null;
      if (publishTimeInput) {
        publishTimeInput.click();
        await sleep(500);

        const monthTarget = `${targetDate.getMonth() + 1}月`;
        const yearTarget = `${targetDate.getFullYear()}年`;
        for (let step = 0; step < 3; step++) {
          const labels = Array.from(root.querySelectorAll<HTMLElement>(".weui-desktop-picker__panel__label")).map(
            (el) => el.textContent?.trim() || "",
          );
          if (labels.some((l) => l.includes(yearTarget)) && labels.some((l) => l.includes(monthTarget))) break;
          const nextBtn = root.querySelector<HTMLElement>(".weui-desktop-btn__icon__right");
          if (!nextBtn) break;
          nextBtn.click();
          await sleep(300);
        }

        const dayStr = String(targetDate.getDate());
        const dayCell = Array.from(root.querySelectorAll<HTMLElement>(".weui-desktop-picker__table a")).find(
          (a) =>
            a.textContent?.trim() === dayStr &&
            !a.classList.contains("weui-desktop-picker__disabled") &&
            !a.classList.contains("weui-desktop-picker__faded"),
        );
        if (dayCell) {
          dayCell.click();
          await sleep(400);
        }

        const timeOnlyInput = root.querySelector('input[placeholder="请选择时间"]') as HTMLInputElement | null;
        if (timeOnlyInput) {
          timeOnlyInput.click();
          await sleep(400);
          const hourStr = pad(targetDate.getHours());
          const minStr = pad(targetDate.getMinutes());
          const timeCols = root.querySelectorAll<HTMLElement>(
            ".weui-desktop-picker__time ol, .weui-desktop-picker__time ul, .weui-desktop-picker__time__list",
          );
          if (timeCols.length >= 2) {
            const hourItem = Array.from(timeCols[0].querySelectorAll<HTMLElement>("li, dd, a")).find(
              (el) => el.textContent?.trim() === hourStr && !el.className.includes("disabled"),
            );
            hourItem?.click();
            await sleep(250);
            const minItem = Array.from(timeCols[1].querySelectorAll<HTMLElement>("li, dd, a")).find(
              (el) => el.textContent?.trim() === minStr && !el.className.includes("disabled"),
            );
            minItem?.click();
            await sleep(250);
          } else {
            setNativeValue(timeOnlyInput, timeStr);
            timeOnlyInput.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }),
            );
            await sleep(400);
            timeOnlyInput.blur();
          }
        }

        if (!publishTimeInput.value.includes(timeStr)) {
          publishTimeInput.removeAttribute("readonly");
          setNativeValue(publishTimeInput, formattedTime);
          publishTimeInput.setAttribute("value", formattedTime);
          publishTimeInput.setAttribute("data-value", formattedTime);
          publishTimeInput.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }),
          );
          await sleep(400);
          publishTimeInput.blur();
        }

        const okBtn = Array.from(
          root.querySelectorAll<HTMLElement>(".weui-desktop-picker__dd button, .weui-desktop-picker__panel button"),
        ).find((b) => b.textContent?.trim() === "确定");
        if (okBtn) {
          okBtn.click();
          await sleep(400);
        } else {
          const outsideEl = root.querySelector<HTMLElement>('div[data-placeholder="添加描述"]');
          outsideEl?.click();
          await sleep(300);
        }
      }
    } catch (error) {
      console.error("setScheduledPublishTime failed:", error);
    }
  }

  async function setCoverFile(fileInput: HTMLInputElement, cover: FileData): Promise<boolean> {
    if (cover.type && !cover.type.includes("image/")) return false;
    const imageFile = await readMediaAsFile(cover, cover.name || "cover.jpg", cover.type || "image/jpeg");
    if (!imageFile) return false;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(imageFile);
    if (dataTransfer.files.length === 0) return false;
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  async function closeCoverModalIfOpen(root: Document | ShadowRoot): Promise<void> {
    const wrap = root.querySelector("div.cover-control-wrap") as HTMLElement | null;
    if (!wrap || !isVisible(wrap)) return;
    const dlg = wrap.closest<HTMLElement>(".weui-desktop-dialog__wrp, .finder-dialog, [role='dialog']") || root;
    const cancelBtn = Array.from(dlg.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => /^(取消|关闭)$/.test(b.textContent?.trim() || "") && !isWeuiDisabled(b),
    );
    if (cancelBtn) {
      cancelBtn.click();
      await sleep(600);
    }
  }

  async function confirmCoverModal(root: Document | ShadowRoot): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      const buttons = root.querySelectorAll<HTMLButtonElement>("div.finder-dialog-footer button");
      const confirmButton = Array.from(buttons).find((b) => b.textContent?.trim() === "确认" && !isWeuiDisabled(b));
      if (confirmButton) {
        confirmButton.click();
        break;
      }
      await sleep(500);
    }
    const closeStart = Date.now();
    while (Date.now() - closeStart < 5_000) {
      const wrap = root.querySelector("div.cover-control-wrap") as HTMLElement | null;
      if (!wrap || !isVisible(wrap)) return;
      await sleep(400);
    }
    await closeCoverModalIfOpen(root);
  }

  async function uploadCover(cover: FileData, root: Document | ShadowRoot): Promise<void> {
    try {
      const coverUploadButton = root.querySelector("div.cover-preview-wrap > div") as HTMLElement | null;
      if (!coverUploadButton) return;

      coverUploadButton.click();
      await waitForElementOptional("div.cover-control-wrap");

      const fileInput = root.querySelector("div.cover-control-wrap input[type='file']") as HTMLInputElement | null;
      if (!fileInput) {
        await closeCoverModalIfOpen(root);
        return;
      }

      if (!(await setCoverFile(fileInput, cover))) {
        await closeCoverModalIfOpen(root);
        return;
      }
      await sleep(1500);
      await confirmCoverModal(root);
    } catch (error) {
      console.error("uploadCover failed:", error);
      await closeCoverModalIfOpen(root);
    }
  }

  async function uploadCoverHorizontal(cover: FileData, root: Document | ShadowRoot): Promise<void> {
    try {
      const editButton = root.querySelector("div.horizon-img-wrap div.edit-btn") as HTMLElement | null;
      if (!editButton) return;

      editButton.click();
      await waitForElementOptional("div.btn-directly-edit");

      const directlyEditButton = root.querySelector("div.btn-directly-edit > button") as HTMLButtonElement | null;
      if (!directlyEditButton) return;

      directlyEditButton.click();
      await waitForElementOptional("div.cover-control-wrap");

      const fileInput = root.querySelector("div.cover-control-wrap input[type='file']") as HTMLInputElement | null;
      if (!fileInput) {
        await closeCoverModalIfOpen(root);
        return;
      }

      if (!(await setCoverFile(fileInput, cover))) {
        await closeCoverModalIfOpen(root);
        return;
      }
      await sleep(1500);
      await confirmCoverModal(root);
    } catch (error) {
      console.error("uploadCoverHorizontal failed:", error);
      await closeCoverModalIfOpen(root);
    }
  }

  async function waitForUploadComplete(
    root: Document | ShadowRoot,
    timeout = 510000,
  ): Promise<"ready" | "login_required" | "timeout"> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (isLoginRequired()) return "login_required";
      const mask = root.querySelector("div.vertical-mask-layer");
      const maskVisible = mask && isVisible(mask);
      const publishBtn = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        /^(发表|定时发表)$/.test(b.textContent?.trim() || ""),
      );
      if (!maskVisible && isWeuiDisabled(publishBtn) && hasShortTitleValidationError(root)) {
        const badTitleInput = root.querySelector(
          'input[placeholder="填写短标题有机会获得更多流量"], input[placeholder="概括视频主要内容，字数建议6-16个字符"], input[placeholder*="短标题"]',
        ) as HTMLInputElement | null;
        if (badTitleInput?.value) {
          setNativeValue(badTitleInput, "");
          badTitleInput.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
          badTitleInput.blur();
          await sleep(600);
          continue;
        }
      }
      if (!maskVisible && !isWeuiDisabled(publishBtn)) return "ready";
      await sleep(2000);
    }
    return "timeout";
  }

  try {
    const {
      content,
      video,
      title,
      tags = [],
      cover,
      horizontalCover,
      verticalCover,
      description,
      original,
      scheduledPublishTime,
    } = data.data as VideoData;

    await sleep(1500);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    const readyInput = await waitForElementOptional('input[type="file"]', 20000);
    if (!readyInput || isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    const root = getRoot();

    // Dismiss initial onboarding/tips modal if present (e.g. "我知道了")
    for (const dlg of Array.from(
      root.querySelectorAll<HTMLElement>(".weui-desktop-dialog__wrp, .finder-dialog, [role='dialog']"),
    )) {
      if (!isVisible(dlg)) continue;
      const ackBtn = Array.from(dlg.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => /^(我知道了|知道了|关闭)$/.test(b.textContent?.trim() || "") && !isWeuiDisabled(b),
      );
      if (ackBtn) {
        ackBtn.click();
        await sleep(500);
      }
    }

    if (!video) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }
    const videoFile = await readMediaAsFile(video, video.name || "video.mp4", video.type || "video/mp4");
    if (!videoFile) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }
    if (!(await uploadVideo(videoFile))) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    // Verify within 12s that wujie-app shadow DOM accepted the upload; retry once if missed.
    const hasUploadStarted = () => {
      const r = getRoot();
      if (r.querySelector('div[data-placeholder="添加描述"], div.post-edit-wrap, div.vertical-mask-layer, video')) {
        return true;
      }
      return /上传中|取消上传|重新上传|编辑视频|添加描述|发表视频/.test(getVisibleRootText(r));
    };
    let started = false;
    const startCheckDeadline = Date.now() + 12_000;
    while (Date.now() < startCheckDeadline) {
      if (hasUploadStarted()) {
        started = true;
        break;
      }
      await sleep(1000);
    }
    if (!started) {
      await uploadVideo(videoFile);
      await sleep(3000);
    }

    await sleep(4000);

    const titleInput = (await waitForElementOptional(
      'input[placeholder="填写短标题有机会获得更多流量"], input[placeholder="概括视频主要内容，字数建议6-16个字符"], input[placeholder*="短标题"]',
      15000,
    )) as HTMLInputElement | null;
    const safeShortTitle = sanitizeShortTitle(title || "", content || description || "");
    if (titleInput && safeShortTitle) {
      setNativeValue(titleInput, safeShortTitle);
      titleInput.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
      titleInput.blur();
      await sleep(450);
      if (hasShortTitleValidationError(getRoot())) {
        const pure = [...safeShortTitle.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "")].slice(0, 16).join("");
        if ([...pure].length >= 6) {
          setNativeValue(titleInput, pure);
          titleInput.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
          titleInput.blur();
          await sleep(350);
        }
        if ([...pure].length < 6 || hasShortTitleValidationError(getRoot())) {
          setNativeValue(titleInput, "");
          titleInput.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
          titleInput.blur();
          await sleep(300);
        }
      }
    }

    const descriptionInput = (await waitForElementOptional(
      'div[data-placeholder="添加描述"]',
    )) as HTMLDivElement | null;
    if (descriptionInput) {
      descriptionInput.focus();
      const cleanBody = stripDuplicateTags(content || description || "", tags);
      if (cleanBody) {
        const pasteEvent = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: new DataTransfer(),
        });
        pasteEvent.clipboardData.setData("text/plain", cleanBody);
        descriptionInput.dispatchEvent(pasteEvent);
        await sleep(500);
      }

      for (const tag of tags.slice(0, 5)) {
        descriptionInput.focus();
        const tagPasteEvent = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: new DataTransfer(),
        });
        tagPasteEvent.clipboardData.setData("text/plain", ` #${tag}`);
        descriptionInput.dispatchEvent(tagPasteEvent);
        await sleep(700);
        descriptionInput.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
          }),
        );
        await sleep(700);
      }
    }

    if (original !== false) {
      const originalLabel = Array.from(root.querySelectorAll<HTMLElement>("label")).find((el) => {
        const text = el.textContent || "";
        return text.includes("声明原创") || text.includes("原创标记");
      });
      const originalInput = (root.querySelector(
        'input[type="checkbox"].declare-original-checkbox, .declare-original-checkbox input[type="checkbox"]',
      ) || originalLabel?.querySelector('input[type="checkbox"]')) as HTMLInputElement | null;
      if (originalInput && !originalInput.checked) {
        originalInput.click();
        await sleep(1000);
        const visibleModal = Array.from(
          root.querySelectorAll<HTMLElement>(".weui-desktop-dialog__wrp, div.declare-body-wrapper"),
        ).find(isVisible);
        if (visibleModal) {
          const declareInput = visibleModal.querySelector<HTMLInputElement>('input[type="checkbox"]');
          if (declareInput && !declareInput.checked) {
            declareInput.click();
            await sleep(800);
          }
          const buttons = visibleModal.querySelectorAll<HTMLButtonElement>("button");
          for (const button of Array.from(buttons)) {
            if (button.textContent?.trim() === "声明原创" && !isWeuiDisabled(button)) {
              button.click();
              await sleep(800);
              break;
            }
          }
        }
      }
    }

    // Wait for video upload/transcode completion BEFORE opening cover modals or toggling schedule picker,
    // so an uncommitted Vue date picker can never disable 定时发表 and deadlock waitForUploadComplete().
    const preCoverUploadStatus = await waitForUploadComplete(getRoot());
    if (preCoverUploadStatus === "login_required") {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    if (preCoverUploadStatus !== "ready") {
      if (data.isAutoPublish !== true) {
        return { postpilotPrepared: true, postpilotPublished: false };
      }
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    const mainCover = verticalCover || cover;
    if (mainCover) {
      await uploadCover(mainCover, getRoot());
      await sleep(1200);
    }
    if (horizontalCover) {
      await uploadCoverHorizontal(horizontalCover, getRoot());
    }

    const uploadStatus = await waitForUploadComplete(getRoot(), 60_000);
    if (uploadStatus === "login_required") {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    if (uploadStatus !== "ready") {
      if (data.isAutoPublish !== true) {
        return { postpilotPrepared: true, postpilotPublished: false };
      }
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    let effectiveScheduled = false;
    const scheduleNowMs = Date.now();
    if (scheduledPublishTime && scheduledPublishTime > scheduleNowMs + 25 * 60_000) {
      const minWeixinScheduleMs = Math.ceil((scheduleNowMs + 125 * 60_000) / (5 * 60_000)) * (5 * 60_000);
      const targetScheduleMs = Math.max(scheduledPublishTime, minWeixinScheduleMs);
      const isScheduleCommitReady = (r: Document | ShadowRoot): boolean => {
        const input = r.querySelector(
          'input[placeholder="请选择发表时间"], input[placeholder*="发表时间"]',
        ) as HTMLInputElement | null;
        if (!input || !/\d{4}-\d{2}-\d{2}/.test(input.value.trim())) return false;
        const schedBtn = Array.from(r.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => (b.textContent?.trim() || "") === "定时发表",
        );
        return Boolean(schedBtn && !isWeuiDisabled(schedBtn));
      };

      for (let attempt = 0; attempt < 2 && !effectiveScheduled; attempt++) {
        await sleep(attempt === 0 ? 800 : 1200);
        const schedRoot = getRoot();
        await setScheduledPublishTime(targetScheduleMs, schedRoot);
        for (let waitIdx = 0; waitIdx < 8; waitIdx++) {
          if (isScheduleCommitReady(getRoot())) {
            effectiveScheduled = true;
            break;
          }
          await sleep(500);
        }
      }

      if (!effectiveScheduled) {
        // Never silently burst-publish a far-future (>2h) scheduled video live if Vue rejected the date picker.
        if (scheduledPublishTime > Date.now() + 2 * 60 * 60_000) {
          return {
            postpilotPrepared: true,
            postpilotPublished: false,
            postpilotReason: "schedule_picker_failed",
          };
        }
        const schedRoot = getRoot();
        const unscheduledLabel = Array.from(schedRoot.querySelectorAll<HTMLElement>("label")).find((el) => {
          const t = el.textContent?.trim() || "";
          return t === "不定时" || t === "不定时发表";
        });
        if (unscheduledLabel) {
          const ownRadio = unscheduledLabel.querySelector<HTMLElement>('input[type="radio"]');
          (ownRadio || unscheduledLabel).click();
          await sleep(600);
        }
      }
    }

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    await sleep(1200);
    const liveRoot = getRoot();
    const visibleDialog = Array.from(
      liveRoot.querySelectorAll<HTMLElement>(".weui-desktop-dialog__wrp, .finder-dialog, [role='dialog']"),
    ).find(isVisible);
    if (visibleDialog) {
      const dlgText = visibleDialog.innerText || visibleDialog.textContent || "";
      if (/扫码|安全验证|微信验证|请在手机微信|请使用微信扫一扫/.test(dlgText)) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "qr_required" };
      }
      const openDialogConfirm = Array.from(visibleDialog.querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => /^(确认|确定|完成)$/.test(b.textContent?.trim() || "") && !isWeuiDisabled(b),
      );
      if (openDialogConfirm) {
        openDialogConfirm.click();
        await sleep(800);
      }
    }

    const postRoot = getRoot();
    const publishButton = Array.from(postRoot.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => /^(发表|定时发表)$/.test(b.textContent?.trim() || "") && !isWeuiDisabled(b),
    );
    if (!publishButton) {
      return {
        postpilotPrepared: !isLoginRequired(),
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "publish_unconfirmed",
      };
    }

    publishButton.scrollIntoView({ block: "center" });
    publishButton.click();
    let confirmed = false;
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const curRoot = getRoot();
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      const dlgTxt = getVisibleDialogsText(curRoot);
      const rootTxt = getVisibleRootText(curRoot);
      const combinedTxt = `${document.body?.innerText || ""}\n${rootTxt}\n${dlgTxt}`;
      if (/登录已过期|重新登录|登录视频号助手/.test(combinedTxt)) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      if (/扫码|安全验证|微信验证|请在手机微信|请使用微信扫一扫/.test(dlgTxt || combinedTxt)) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "qr_required" };
      }
      // Handle post-click confirmation modals (e.g. "声明原创的视频有机会获得广告分成" -> "直接发表")
      const postClickDialog = Array.from(
        curRoot.querySelectorAll<HTMLElement>(".weui-desktop-dialog__wrp, .finder-dialog, [role='dialog']"),
      ).find(isVisible);
      if (postClickDialog) {
        const confirmBtn = Array.from(postClickDialog.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => /^(直接发表|确认发表|继续发表|确定)$/.test(b.textContent?.trim() || "") && !isWeuiDisabled(b),
        );
        if (confirmBtn) {
          confirmBtn.click();
          await sleep(800);
          continue;
        }
      }
      const composerGone = !curRoot.querySelector('div[data-placeholder="添加描述"]');
      if (
        location.pathname.includes("/post/list") ||
        location.pathname.includes("/post/manage") ||
        /发表成功|定时发表成功|已定时发表/.test(combinedTxt) ||
        (composerGone && /视频管理|全部动态|发表视频/.test(combinedTxt))
      ) {
        confirmed = true;
        break;
      }
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      postpilotUrl: confirmed ? location.href : undefined,
      postpilotReason: confirmed
        ? effectiveScheduled
          ? "scheduled_confirmed"
          : "published_confirmed"
        : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("WeiXinVideo 发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
