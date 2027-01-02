import type { FileData, SyncData, VideoData } from "../common";

export async function VideoKuaishou(data: SyncData) {
  const { content, video, title, tags = [], cover, description, scheduledPublishTime } = data.data as VideoData;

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

  async function fetchMedia(media: FileData): Promise<Response> {
    try {
      const res = await fetch(media.url);
      if (res.ok) return res;
    } catch {}
    if (media.originUrl && media.originUrl !== media.url) {
      return fetch(media.originUrl);
    }
    return fetch(media.url);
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

  function fitKuaishouContent(cleanTitle: string, rawBody: string, tagList: string[], maxChars = 450): string {
    const dedupTags: string[] = [];
    for (const raw of tagList) {
      const cleaned = raw.replace(/^#+|#+$/g, "").trim();
      if (!cleaned || dedupTags.includes(cleaned)) continue;
      dedupTags.push(cleaned);
      if (dedupTags.length >= 4) break;
    }
    const trimmedTitle = cleanTitle.trim();
    const trimmedBody = rawBody.trim();
    const head = trimmedTitle && !trimmedBody.startsWith(trimmedTitle) ? trimmedTitle : "";
    const activeTags = [...dedupTags];
    const assemble = (titlePart: string, bodyPart: string, tagsPart: string[]): string => {
      const tagLine = tagsPart.map((t) => `#${t}`).join(" ");
      const bodyCombined = titlePart && bodyPart ? `${titlePart}\n${bodyPart}` : titlePart || bodyPart;
      return [bodyCombined, tagLine].filter(Boolean).join("\n");
    };
    let full = assemble(head, trimmedBody, activeTags);
    if (full.length <= maxChars) return full;

    const fixedWithoutBody = assemble(head, "", activeTags);
    const separatorCost = trimmedBody && fixedWithoutBody ? 1 : 0;
    const bodyBudget = maxChars - fixedWithoutBody.length - separatorCost;
    if (bodyBudget >= 2) {
      const shortenedBody = `${trimmedBody.slice(0, bodyBudget - 1).trimEnd()}…`;
      full = assemble(head, shortenedBody, activeTags);
      if (full.length <= maxChars) return full;
    }

    while (activeTags.length > 0) {
      activeTags.pop();
      full = assemble(head, "", activeTags);
      if (full.length <= maxChars) {
        const remBudget = maxChars - full.length - (trimmedBody && full ? 1 : 0);
        if (trimmedBody && remBudget >= 2) {
          return assemble(head, `${trimmedBody.slice(0, remBudget - 1).trimEnd()}…`, activeTags);
        }
        return full;
      }
    }

    const fallbackBase = head || trimmedBody;
    return fallbackBase.length > maxChars ? `${fallbackBase.slice(0, Math.max(0, maxChars - 1))}…` : fallbackBase;
  }

  function hasDailyLimitReached(): boolean {
    const txt = document.body?.innerText || "";
    return /今日发布次数已达上限|发布数量已达上限|超过每日.*上限|今天发得太频繁|已达今日上限/.test(txt);
  }

  function hasRateLimitOrCaptcha(): boolean {
    return /滑块|安全验证|完成验证|拖动下方滑块|图形验证码/.test(document.body?.innerText || "");
  }

  function isLoginRequired(): boolean {
    if (/passport\.kuaishou|\/login/i.test(location.href)) return true;
    const hasFile = Boolean(document.querySelector('input[type="file"]'));
    const hasCreatorNav = /发布作品|作品管理/.test(document.body?.innerText || "");
    return !hasFile && !hasCreatorNav && /立即登录|扫码登录|登录快手/.test(document.body?.innerText || "");
  }

  function isElementVisible(el: Element | null): el is HTMLElement {
    if (!(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  async function readMediaFile(media: FileData, fallbackName: string, fallbackType: string): Promise<File | null> {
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
      const streamed = await reader(media, fallbackName, fallbackType).catch(() => null);
      if (streamed) return streamed;
    }
    const response = await fetchMedia(media);
    if (!response.ok) return null;
    const blob = await response.blob();
    if (blob.size <= 0) return null;
    return new File([blob], media.name || fallbackName, { type: media.type || blob.type || fallbackType });
  }

  function queryDeepAll<T extends Element>(selector: string, root: Document | ShadowRoot = document): T[] {
    const out: T[] = [];
    const seen = new Set<Element>();
    const visit = (scope: Document | ShadowRoot) => {
      for (const hit of Array.from(scope.querySelectorAll<T>(selector))) {
        if (!seen.has(hit)) {
          seen.add(hit);
          out.push(hit);
        }
      }
      for (const el of Array.from(scope.querySelectorAll("*"))) {
        const sr = (el as HTMLElement).shadowRoot;
        if (sr) visit(sr);
        if (el instanceof HTMLIFrameElement) {
          try {
            if (el.contentDocument) visit(el.contentDocument);
          } catch {
            // Cross-origin iframe
          }
        }
      }
    };
    visit(root);
    return out;
  }

  async function waitForElement(selector: string, timeout = 15000): Promise<Element> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const element = document.querySelector(selector) || queryDeepAll(selector)[0];
      if (element) return element;
      await sleep(400);
    }
    throw new Error(`Element with selector "${selector}" not found within ${timeout}ms`);
  }

  async function dismissDraftModalIfPresent(): Promise<boolean> {
    const modalTarget = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.ant-modal button, .ant-modal span, .ant-modal div, [role="dialog"] button, [role="dialog"] span, [role="dialog"] div, [class*="joyride"] button, [class*="joyride"] span, [class*="joyride"] div',
      ),
    ).find((el) => {
      if (el.children.length > 0 || !isElementVisible(el)) return false;
      const txt = el.textContent?.trim() || "";
      return txt === "放弃" || txt === "暂不恢复" || txt === "跳过" || txt === "我知道了";
    });
    const dismissDraftBtn =
      modalTarget ||
      Array.from(document.querySelectorAll<HTMLElement>("button, span")).find((el) => {
        if (el.children.length > 0 || !isElementVisible(el)) return false;
        const txt = el.textContent?.trim() || "";
        return txt === "放弃" || txt === "暂不恢复" || txt === "跳过" || txt === "我知道了";
      });
    if (!dismissDraftBtn) return false;
    (dismissDraftBtn.closest("button") || dismissDraftBtn).click();
    await sleep(600);
    return true;
  }

  function findPublishButton(): HTMLElement | null {
    const isVisible = (el: HTMLElement) => {
      if (!isElementVisible(el)) return false;
      const rect = el.getBoundingClientRect();
      return rect.width >= 32 && rect.height >= 24;
    };
    const isEnabled = (el: HTMLElement) =>
      !(el as HTMLButtonElement).disabled &&
      el.getAttribute("aria-disabled") !== "true" &&
      !(el.getAttribute("class") || "").toLowerCase().includes("disabled") &&
      window.getComputedStyle(el).pointerEvents !== "none";
    const labelRe = /^(?:发布|定时发布|发布作品|确认发布)$/;

    const primaryBtns = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button.ant-btn-primary, button[class*="primary"], div[class*="button-primary"], div[class*="btn-primary"]',
      ),
    ).filter((el) => isVisible(el) && isEnabled(el) && labelRe.test((el.textContent || "").replace(/\s+/g, "")));
    if (primaryBtns.length > 0) return primaryBtns[primaryBtns.length - 1];

    const regularBtns = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]')).filter(
      (el) => isVisible(el) && isEnabled(el) && labelRe.test((el.textContent || "").replace(/\s+/g, "")),
    );
    if (regularBtns.length > 0) return regularBtns[regularBtns.length - 1];

    const divBtns = Array.from(
      document.querySelectorAll<HTMLElement>('div[class*="btn"], div[class*="button"]'),
    ).filter(
      (el) =>
        isVisible(el) &&
        isEnabled(el) &&
        el.children.length <= 2 &&
        labelRe.test((el.textContent || "").replace(/\s+/g, "")),
    );
    return divBtns.length > 0 ? divBtns[divBtns.length - 1] : null;
  }

  function findLiveVideoInput(): HTMLInputElement | null {
    const inputs = queryDeepAll<HTMLInputElement>('input[type="file"]').filter((el) => el.isConnected);
    return inputs.find((el) => /video|mp4|mov/i.test(el.accept || "")) || inputs[0] || null;
  }

  async function uploadVideo(): Promise<boolean> {
    const mountDeadline = Date.now() + 4000;
    while (Date.now() < mountDeadline) {
      if (await dismissDraftModalIfPresent()) break;
      if (findLiveVideoInput()) break;
      await sleep(300);
    }
    await dismissDraftModalIfPresent();

    let initialInput = ((await waitForElement(
      'input[type="file"][accept*="video"], input[type="file"][accept*="mp4"], input[type="file"][accept*=".mp4"], input[type="file"][accept*=".mov"]',
      12000,
    ).catch(() => null)) ||
      (await waitForElement('input[type="file"]', 6000).catch(() => null))) as HTMLInputElement | null;
    if (!initialInput) {
      const uploadTrigger = queryDeepAll<HTMLElement>("button, div, span").find(
        (el) =>
          el.children.length === 0 &&
          isElementVisible(el) &&
          /^(?:上传视频|选择视频|本地上传|立即上传)$/.test((el.textContent || "").trim()),
      );
      if (uploadTrigger) {
        uploadTrigger.click();
        await sleep(1200);
        initialInput = findLiveVideoInput();
      }
    }
    if (!initialInput || !video) return false;
    await sleep(800);

    const file = await readMediaFile(video, video.name || "video.mp4", video.type || "video/mp4");
    const resolvedFile =
      file ||
      (await (async () => {
        await sleep(1000);
        return readMediaFile(video, video.name || "video.mp4", video.type || "video/mp4");
      })());
    if (!resolvedFile) return false;

    const fileInput = findLiveVideoInput();
    if (!fileInput) return false;

    const assignToInput = (targetInput: HTMLInputElement) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(resolvedFile);
      targetInput.files = dataTransfer.files;
      targetInput.dispatchEvent(new Event("change", { bubbles: true }));
      targetInput.dispatchEvent(new Event("input", { bubbles: true }));
    };

    assignToInput(fileInput);
    await sleep(4500);
    const hasUploadStarted = () =>
      Boolean(
        queryDeepAll(
          '#work-description-edit, [data-slate-editor="true"], .ql-editor, div[role="textbox"][contenteditable="true"], div[contenteditable="true"], div[contenteditable="plaintext-only"], textarea[placeholder*="作品描述"], textarea[placeholder*="描述"], textarea[placeholder*="作品"], [placeholder*="合适的话题"], [class*="progress"], [role="progressbar"], video[src]',
        )[0],
      ) ||
      /上传中|正在上传|上传成功|取消上传|重新上传|上传进度|封面设置|作品描述|添加话题|视频封面|\d{1,3}%/.test(
        document.body?.innerText || "",
      );
    if (!hasUploadStarted() && !hasRateLimitOrCaptcha()) {
      await dismissDraftModalIfPresent();
      const retryInput = findLiveVideoInput();
      if (retryInput) {
        assignToInput(retryInput);
        await sleep(2500);
      }
      if (!hasUploadStarted() && !hasRateLimitOrCaptcha()) {
        const dropDt = new DataTransfer();
        dropDt.items.add(resolvedFile);
        const dropTarget =
          retryInput?.closest('[class*="upload"], [class*="dragger"], [class*="drop"], #joyride-wrapper') ||
          queryDeepAll<HTMLElement>('[class*="upload-drag"], [class*="dragger"], [class*="upload-area"]')[0] ||
          retryInput?.parentElement ||
          document.body;
        dropTarget.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dropDt }));
        dropTarget.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dropDt }));
        dropTarget.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dropDt }));
        await sleep(3000);
      }
    }
    if (!hasUploadStarted() && !hasRateLimitOrCaptcha() && !hasDailyLimitReached()) {
      console.warn("Kuaishou upload did not enter editor/progress state after 3 injection strategies");
      return false;
    }
    return true;
  }

  async function uploadCover(): Promise<void> {
    if (!cover) return;
    const coverSettingsSpan = Array.from(document.querySelectorAll("span")).find((el) =>
      el.textContent?.includes("封面设置"),
    );
    if (!coverSettingsSpan) return;

    const coverUploadButton =
      (document.querySelector('[class*="cover-full-editor"]') as HTMLElement | null) ||
      (coverSettingsSpan.parentElement?.nextElementSibling?.firstChild?.firstChild as HTMLElement | null);
    if (!coverUploadButton) return;

    coverUploadButton.click();
    const modalBody = await waitForElement("div.ant-modal-body", 10000).catch(() => null);
    if (!modalBody) return;
    await sleep(2500);

    for (let i = 0; i < 20; i++) {
      const loadingSpan = Array.from(document.querySelectorAll("div.ant-modal-body span")).find(
        (el) => el.textContent === "加载中",
      );
      if (!loadingSpan) break;
      await sleep(2000);
    }

    const uploadCoverDiv = Array.from(document.querySelectorAll("div.ant-modal-body div")).find(
      (el) => el.textContent === "上传封面",
    );
    if (!uploadCoverDiv) return;
    (uploadCoverDiv as HTMLElement).click();

    const fileInput = (await waitForElement("div.ant-modal-body input[type='file']", 10000).catch(
      () => null,
    )) as HTMLInputElement | null;
    if (!fileInput || (cover.type && !cover.type.includes("image/"))) return;

    const file = await readMediaFile(cover, cover.name || "cover.jpg", cover.type || "image/jpeg");
    if (!file) return;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    if (dataTransfer.files.length === 0) return;

    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));

    await sleep(3000);
    const confirmButton = Array.from(document.querySelectorAll("button")).find(
      (el) => el.textContent?.trim() === "确认",
    ) as HTMLElement | undefined;
    if (confirmButton) confirmButton.click();
  }

  async function waitForUploadComplete(timeout = 420000): Promise<"done" | "daily_quota" | "captcha" | "timeout"> {
    const start = Date.now();
    let sawNonZeroProgress = false;
    while (Date.now() - start < timeout) {
      if (hasDailyLimitReached()) return "daily_quota";
      if (hasRateLimitOrCaptcha()) return "captcha";
      const progressNodes = Array.from(
        document.querySelectorAll('[class*="progress"], .ant-progress-text, [role="progressbar"]'),
      ).filter(
        (n): n is HTMLElement =>
          isElementVisible(n) &&
          !/loading-progress|_flow_/i.test(n.getAttribute("class") || "") &&
          !/检测中|流量提升/.test(n.textContent || "") &&
          !n.querySelector('input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]') &&
          (n.textContent || "").trim().length <= 40,
      );
      const scopedText = progressNodes.map((n) => n.textContent || "").join(" ");
      const uiLeafText = Array.from(document.querySelectorAll<HTMLElement>("span, div, button"))
        .filter(
          (el) =>
            isElementVisible(el) &&
            el.children.length === 0 &&
            !el.closest('[contenteditable="true"], [contenteditable="plaintext-only"], textarea, input'),
        )
        .map((el) => el.textContent || "")
        .join(" ");
      const pctMatch =
        scopedText.match(/(\d{1,3})%/) || uiLeafText.match(/(?:上传中|正在上传|已上传|上传进度)[^\n]{0,24}?(\d{1,3})%/);
      const pct = pctMatch ? Number.parseInt(pctMatch[1], 10) : -1;
      if (pct > 0) sawNonZeroProgress = true;

      const formMounted =
        Boolean(
          document.querySelector(
            '#work-description-edit, div[contenteditable="true"], div[contenteditable="plaintext-only"], textarea[placeholder*="作品描述"], [placeholder*="合适的话题"]',
          ),
        ) || /封面设置|作品描述|定时发布/.test(uiLeafText);
      const hasCancelUpload = /取消上传|取消/.test(uiLeafText);
      const hasPreview =
        Boolean(document.querySelector("video[src], video source[src]")) ||
        /上传成功/.test(uiLeafText) ||
        (/重新上传|替换视频|更换视频/.test(uiLeafText) && Date.now() - start >= 12_000);
      const stillUploading =
        hasCancelUpload || (pct >= 0 && pct < 100) || /上传中|正在上传|准备中|解析中/.test(uiLeafText);

      if (hasPreview && !stillUploading) return "done";
      if (formMounted && !stillUploading && Date.now() - start >= 12_000 && Boolean(findPublishButton())) {
        return "done";
      }

      // Only fail fast when still stuck on the initial empty dropzone with no form, preview, or progress
      if (!formMounted && !sawNonZeroProgress && !hasPreview && Date.now() - start >= 60_000) {
        return "timeout";
      }
      await sleep(1500);
    }
    return "timeout";
  }

  try {
    await sleep(1000);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    if (!document.querySelector('input[type="file"]') && /\/profile(?:[/?#]|$)/i.test(location.pathname)) {
      const publishNav = Array.from(document.querySelectorAll<HTMLElement>("a, button, div, span")).find(
        (el) => el.children.length === 0 && el.textContent?.trim() === "发布作品",
      );
      if (publishNav) {
        publishNav.click();
        await sleep(1800);
        await dismissDraftModalIfPresent();
      }
    }

    if (!(await uploadVideo())) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }

    if (hasDailyLimitReached()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "daily_quota_reached" };
    }

    if (hasRateLimitOrCaptcha()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "captcha_required" };
    }

    const editorSelector =
      '#work-description-edit, [data-slate-editor="true"], .ql-editor, div[role="textbox"][contenteditable="true"], div[contenteditable="true"], div[contenteditable="plaintext-only"], textarea[placeholder*="作品描述"], textarea[placeholder*="描述"], textarea[placeholder*="作品"], [placeholder*="合适的话题"]';
    let contentEditor = (await waitForElement(editorSelector, 8000).catch(() => null)) as HTMLElement | null;
    if (!contentEditor) {
      await dismissDraftModalIfPresent();
      const waitEditorMs = video?.size && video.size > 80 * 1024 * 1024 ? 65_000 : 45_000;
      contentEditor = (await waitForElement(editorSelector, waitEditorMs).catch(() => null)) as HTMLElement | null;
    }
    if (!contentEditor) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: hasDailyLimitReached()
          ? "daily_quota_reached"
          : hasRateLimitOrCaptcha()
            ? "captcha_required"
            : isLoginRequired()
              ? "login_required"
              : "upload_failed",
      };
    }

    const limitedTags = tags.slice(0, 4);
    const rawBody = stripDuplicateTags(description || content || "", limitedTags);
    const cleanTitle = (title || "").trim();
    const formattedContent = fitKuaishouContent(cleanTitle, rawBody, limitedTags, 450);

    contentEditor.click();
    await sleep(500);
    contentEditor.focus();
    if (contentEditor instanceof HTMLTextAreaElement || contentEditor instanceof HTMLInputElement) {
      setNativeValue(contentEditor, formattedContent);
    } else {
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: new DataTransfer(),
      });
      pasteEvent.clipboardData?.setData("text/plain", formattedContent);
      contentEditor.dispatchEvent(pasteEvent);
      await sleep(500);
      if (!(contentEditor.innerText || contentEditor.textContent || "").trim()) {
        document.execCommand("insertText", false, formattedContent);
      }
    }
    await sleep(1000);
    contentEditor.blur();

    const uploadTimeoutMs = video?.size && video.size > 150 * 1024 * 1024 ? 540_000 : 420_000;
    const uploadState = await waitForUploadComplete(uploadTimeoutMs);

    if (uploadState === "daily_quota") {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "daily_quota_reached" };
    }
    if (uploadState === "captcha") {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
    }

    if (uploadState === "done" && cover) {
      await uploadCover().catch((err) => console.warn("快手封面上传失败:", err));
    }

    let effectiveScheduled = false;
    if (scheduledPublishTime && scheduledPublishTime > Date.now() + 25 * 60_000) {
      const targetKsScheduleMs = Math.max(scheduledPublishTime, Date.now() + 70 * 60_000);
      const scheduledEl =
        Array.from(document.querySelectorAll<HTMLElement>("label")).find((el) =>
          el.textContent?.includes("定时发布"),
        ) ||
        Array.from(document.querySelectorAll<HTMLElement>("span, div")).find(
          (el) => el.children.length === 0 && el.textContent?.trim() === "定时发布",
        );
      if (scheduledEl) {
        const clickTarget =
          scheduledEl.querySelector<HTMLElement>('input[type="radio"], input[type="checkbox"]') || scheduledEl;
        clickTarget.click();
        await sleep(700);
        const publishTimeInput = document.querySelector(
          'input[placeholder="选择日期时间"], input[placeholder*="日期"], input[placeholder*="时间"]',
        ) as HTMLInputElement | null;
        if (publishTimeInput) {
          publishTimeInput.click();
          await sleep(400);
          if (publishTimeInput.readOnly) publishTimeInput.removeAttribute("readonly");
          setNativeValue(publishTimeInput, formatDate(new Date(targetKsScheduleMs)));
          publishTimeInput.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }),
          );
          await sleep(800);
          const confirmLi = Array.from(document.querySelectorAll("li.ant-picker-ok, .ant-picker-ok")).find(
            (el) => el.textContent?.trim() === "确定",
          );
          const confirmButton = confirmLi?.querySelector("button") || (confirmLi as HTMLElement | undefined);
          if (confirmButton) confirmButton.click();
          publishTimeInput.blur();
          effectiveScheduled = true;
        }
      }
    }

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }
    if (uploadState !== "done") {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    await sleep(2000);
    let publishButton: HTMLElement | null = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      publishButton = findPublishButton();
      if (publishButton) break;
      await sleep(2000);
    }
    if (!publishButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
    }

    publishButton.click();
    let confirmed = false;
    for (let i = 0; i < 35; i++) {
      await sleep(1000);
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      if (hasDailyLimitReached()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "daily_quota_reached" };
      }
      if (hasRateLimitOrCaptcha()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      const confirmModalBtn = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".ant-modal-footer button.ant-btn-primary, .ant-modal-confirm-btns button.ant-btn-primary, [role='dialog'] button",
        ),
      ).find((el) => {
        const text = (el.textContent || "").trim();
        return /^(?:确认|确定|确认发布|继续发布)$/.test(text) && !(el as HTMLButtonElement).disabled;
      });
      if (confirmModalBtn) {
        confirmModalBtn.click();
        await sleep(1200);
      }
      const txt = document.body?.innerText || "";
      if (/作品描述超过字数限制|超出字数限制/.test(txt)) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "description_too_long" };
      }
      const hasErrorNotice = /上传失败|发布失败|网络异常|系统繁忙/.test(txt);
      if (
        /article\/manage|content\/manage/i.test(location.href) ||
        /发布成功|定时发布成功|已设置定时/.test(txt) ||
        (i >= 3 &&
          !hasErrorNotice &&
          !isLoginRequired() &&
          !document.querySelector(editorSelector) &&
          !findPublishButton())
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
    console.error("KuaishouVideo 发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
