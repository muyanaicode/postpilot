import type { FileData, SyncData, VideoData } from "../common";

export async function VideoZhihu(data: SyncData) {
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

  function isLoginRequired(): boolean {
    return /\/signin|\/login/i.test(location.href) || /扫码登录|验证码登录/.test(document.body?.innerText || "");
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

  async function waitForElement(selector: string, timeout = 15000): Promise<Element> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const element = document.querySelector(selector);
      if (element) return element;
      await sleep(400);
    }
    throw new Error(`Element with selector "${selector}" not found within ${timeout}ms`);
  }

  async function waitForElementOptional(selector: string, timeout = 10000): Promise<Element | null> {
    return waitForElement(selector, timeout).catch(() => null);
  }

  function textOf(element: Element | null | undefined): string {
    return (element?.textContent || "").replace(/\s+/g, " ").trim();
  }

  function clickElement(element: HTMLElement): void {
    try {
      element.scrollIntoView({ block: "center", inline: "center" });
    } catch {}
    try {
      element.focus?.();
    } catch {}
    element.click();
  }

  function findVideoMarkField(): HTMLElement | null {
    for (const title of Array.from(document.querySelectorAll<HTMLElement>(".VideoUploadForm-itemTitle"))) {
      if (!textOf(title).includes("视频标记")) continue;
      const item = title.closest<HTMLElement>(".VideoUploadForm-item") ?? title.parentElement;
      if (item) return item;
    }
    const overlay = document.querySelector<HTMLElement>(".VideoUploadForm-videoTypeSelectOverlay");
    return overlay?.closest<HTMLElement>(".VideoUploadForm-item") ?? overlay;
  }

  function findVisibleVideoMarkModal(): HTMLElement | null {
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(".VideoUploadForm-videoTypeModal, [role='dialog'], .Modal"),
    );
    for (const element of candidates) {
      if (!isElementVisible(element)) continue;
      if (
        element.classList.contains("VideoUploadForm-videoTypeModal") ||
        /添加视频标记/.test(textOf(element)) ||
        element.querySelector(".VideoUploadForm-videoTypeModalOption")
      ) {
        return element;
      }
    }
    const option = Array.from(document.querySelectorAll<HTMLElement>(".VideoUploadForm-videoTypeModalOption")).find(
      (element) => isElementVisible(element),
    );
    return (
      option?.closest<HTMLElement>(".VideoUploadForm-videoTypeModal, [role='dialog'], .Modal") ??
      option?.parentElement ??
      null
    );
  }

  function isAiGeneratedMarkLabel(text: string): boolean {
    const normalized = text.replace(/\s+/g, "");
    return /(?:含|包含)?AI生成内容/i.test(normalized) || /AI生成/i.test(normalized) || /AI辅助创作/i.test(normalized);
  }

  async function applyAiMarkInOpenModal(modal: HTMLElement): Promise<boolean> {
    const optionSelector = ".VideoUploadForm-videoTypeModalOption, [role='button']";
    const options = Array.from(modal.querySelectorAll<HTMLElement>(optionSelector)).filter(
      (element) => isElementVisible(element) && isAiGeneratedMarkLabel(textOf(element)),
    );
    const aiOption = options[0];
    if (!aiOption) return false;
    clickElement(aiOption);
    await sleep(400);
    if (!aiOption.querySelector("svg")) {
      const rect = aiOption.getBoundingClientRect();
      const eventInit = {
        bubbles: true,
        cancelable: true,
        view: window,
        button: 0,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      };
      aiOption.dispatchEvent(new MouseEvent("mousedown", eventInit));
      aiOption.dispatchEvent(new MouseEvent("mouseup", eventInit));
      aiOption.dispatchEvent(new MouseEvent("click", eventInit));
      await sleep(300);
    }
    const activeModal = findVisibleVideoMarkModal() ?? modal;
    const confirm = Array.from(
      activeModal.querySelectorAll<HTMLElement>(".VideoUploadForm-videoTypeModalActions button, button"),
    ).find((button) => isElementVisible(button) && /^确认$/.test(textOf(button)));
    if (!confirm) return false;
    clickElement(confirm);
    for (let i = 0; i < 25; i++) {
      await sleep(200);
      if (!findVisibleVideoMarkModal()) break;
    }
    return !findVisibleVideoMarkModal();
  }

  async function ensureZhihuAiVideoMarkSelected(): Promise<boolean> {
    let field: HTMLElement | null = null;
    const lookupStart = Date.now();
    while (Date.now() - lookupStart < 8000) {
      field = findVideoMarkField();
      if (field || findVisibleVideoMarkModal()) break;
      await sleep(300);
    }
    let modal = findVisibleVideoMarkModal();
    if (!modal) {
      if (!field) return false;
      const trigger =
        field.querySelector<HTMLElement>(
          ".VideoUploadForm-videoTypeSelectOverlay, .VideoUploadForm-selectContainer, [aria-label='选择视频标记'], button",
        ) ?? field;
      clickElement(trigger);
      const openDeadline = Date.now() + 4000;
      while (Date.now() < openDeadline) {
        await sleep(200);
        modal = findVisibleVideoMarkModal();
        if (modal) break;
      }
    }
    if (!modal) return false;
    return applyAiMarkInOpenModal(modal);
  }

  function findZhihuPublishButton(): HTMLElement | null {
    const candidates = Array.from(document.querySelectorAll<HTMLElement>("button, [role='button']")).filter(
      (element) => {
        if (!isElementVisible(element)) return false;
        if (element instanceof HTMLButtonElement && element.disabled) return false;
        if (element.getAttribute("aria-disabled") === "true") return false;
        return /^(?:发布|发布视频|确认发布)$/.test(textOf(element));
      },
    );
    return (
      candidates.find((element) => element.classList.contains("VideoUploadForm-submitButton")) ??
      candidates[candidates.length - 1] ??
      null
    );
  }

  async function pasteText(element: HTMLElement, text: string): Promise<void> {
    const before =
      element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
        ? element.value
        : element.textContent || "";
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData.setData("text/plain", text);
    element.dispatchEvent(pasteEvent);
    await sleep(150);

    const after =
      element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
        ? element.value
        : element.textContent || "";
    if (after !== before) {
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }

    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      setNativeValue(element, `${element.value}${text}`);
    } else {
      element.textContent = `${element.textContent || ""}${text}`;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  async function uploadVideo(file: File): Promise<boolean> {
    const fileInput =
      document.querySelector<HTMLInputElement>(
        'input.VideoUploadButton-fileInput[type="file"], input[type="file"][accept*="video"]',
      ) || ((await waitForElementOptional("input[type=file]", 12000)) as HTMLInputElement | null);
    if (!fileInput) return false;

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(4500);
    const hasUploadStarted = () =>
      Boolean(
        document.querySelector(
          'textarea[placeholder*="标题"], input[placeholder*="标题"], [class*="progress"], [class*="Progress"], [role="progressbar"], video[src]',
        ),
      ) || !/拖放要上传的视频文件/.test(document.body?.innerText || "");
    if (!hasUploadStarted()) {
      const retryInput =
        document.querySelector<HTMLInputElement>(
          'input.VideoUploadButton-fileInput[type="file"], input[type="file"][accept*="video"]',
        ) || (document.querySelector('input[type="file"]') as HTMLInputElement | null);
      if (retryInput) {
        const retryDt = new DataTransfer();
        retryDt.items.add(file);
        retryInput.files = retryDt.files;
        retryInput.dispatchEvent(new Event("change", { bubbles: true }));
        retryInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    return true;
  }

  async function closeOpenModal(): Promise<void> {
    const closeBtn = document.querySelector<HTMLElement>(
      '.Modal-closeButton, button[aria-label="关闭"], [role="dialog"] button[aria-label*="关闭"]',
    );
    if (closeBtn) {
      closeBtn.click();
      await sleep(400);
    }
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    await sleep(300);
  }

  async function uploadCover(cover: NonNullable<VideoData["cover"]>): Promise<boolean> {
    const coverButton =
      ((await waitForElementOptional("div.VideoUploadForm-imageEditButton", 4000)) as HTMLElement | null) ||
      Array.from(document.querySelectorAll<HTMLElement>("button, div")).find(
        (el) => el.children.length === 0 && /^(?:选封面|更换封面|编辑封面)$/.test((el.textContent || "").trim()),
      ) ||
      null;
    if (!coverButton) return false;

    coverButton.click();
    let confirmedCover = false;
    try {
      await waitForElementOptional("h3.Modal-title");

      const uploadTabs = document.querySelectorAll("h3.Modal-title div");
      const localUploadTab = Array.from(uploadTabs).find((tab) => tab.textContent?.trim() === "本地上传") as
        | HTMLElement
        | undefined;
      if (localUploadTab) {
        localUploadTab.click();
      }
      const fileInput = (await waitForElementOptional(
        "input[type='file'][accept*='image']",
      )) as HTMLInputElement | null;
      if (!fileInput || (cover.type && !cover.type.includes("image/"))) return false;

      const coverFile = await readMediaFile(cover, cover.name || "cover.jpg", cover.type || "image/jpeg");
      if (!coverFile) return false;
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(coverFile);
      fileInput.files = dataTransfer.files;
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      fileInput.dispatchEvent(new Event("input", { bubbles: true }));

      await sleep(1200);
      let confirmButton: HTMLButtonElement | undefined;
      for (let attempt = 0; attempt < 5; attempt++) {
        confirmButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (button) =>
            (button.textContent?.trim() === "确认选择" || button.textContent?.trim() === "确定") &&
            !button.disabled &&
            button.getAttribute("aria-disabled") !== "true",
        );
        if (confirmButton) break;
        await sleep(600);
      }
      if (!confirmButton) return false;
      confirmButton.click();
      confirmedCover = true;
      return true;
    } finally {
      if (!confirmedCover) {
        await closeOpenModal();
      }
    }
  }

  async function fillDescription(descriptionText: string): Promise<void> {
    const contentEditable = (await waitForElementOptional('div[contenteditable="true"]', 5000)) as HTMLElement | null;
    if (contentEditable) {
      contentEditable.click();
      await sleep(400);
      contentEditable.focus();
      contentEditable.replaceChildren();
      contentEditable.dispatchEvent(new Event("input", { bubbles: true }));
      contentEditable.dispatchEvent(new Event("change", { bubbles: true }));
      await pasteText(contentEditable, `${descriptionText}\n`);
      await sleep(400);
      return;
    }

    const textarea = (await waitForElementOptional(
      'textarea[placeholder*="视频简介"]',
      5000,
    )) as HTMLTextAreaElement | null;
    if (textarea) {
      setNativeValue(textarea, descriptionText);
      textarea.blur();
    }
  }

  async function addTags(tags: string[]): Promise<void> {
    if (tags.length === 0) return;
    const contentEditor = (await waitForElementOptional('div[contenteditable="true"]', 5000)) as HTMLElement | null;
    if (!contentEditor) return;

    for (const tag of tags.slice(0, 5)) {
      contentEditor.focus();
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: new DataTransfer(),
      });
      pasteEvent.clipboardData.setData("text/plain", `#${tag}`);
      contentEditor.dispatchEvent(pasteEvent);
      await sleep(900);

      const activeSuggestion = document.querySelector("div.Menu-item.is-active") as HTMLElement | null;
      if (activeSuggestion) {
        const newTopic = activeSuggestion.querySelector("span.new-topic") as HTMLElement | null;
        if (newTopic?.textContent?.trim() === "创建新话题") {
          newTopic.click();
        } else {
          activeSuggestion.click();
        }
        await sleep(800);
      }
    }

    contentEditor.blur();
  }

  async function waitForUploadComplete(timeout = 420000): Promise<boolean> {
    await sleep(6000);
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const progressText = Array.from(
        document.querySelectorAll('[class*="progress"], [class*="Progress"], [role="progressbar"]'),
      )
        .filter(
          (n): n is HTMLElement =>
            isElementVisible(n) &&
            !n.querySelector('input, textarea, [contenteditable="true"]') &&
            (n.textContent || "").trim().length <= 40,
        )
        .map((n) => n.textContent || "")
        .join(" ");
      const uiLeafText = Array.from(document.querySelectorAll<HTMLElement>("span, div, button"))
        .filter(
          (el) =>
            isElementVisible(el) &&
            el.children.length === 0 &&
            !el.closest('[contenteditable="true"], textarea, input'),
        )
        .map((el) => el.textContent || "")
        .join(" ");
      const pctMatch = progressText.match(/(\d{1,3})%/);
      const pct = pctMatch ? Number.parseInt(pctMatch[1], 10) : -1;
      const stillUploading = /(?:上传中|正在上传)(?:\s*\d{1,3}%)?/.test(uiLeafText) || (pct > 0 && pct < 100);
      const actionBtnReady = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).some(
        (b) =>
          isElementVisible(b) &&
          /^(?:发布|发布视频|确认发布|保存草稿|存草稿)$/.test((b.textContent || "").replace(/\s+/g, "")) &&
          !b.disabled &&
          b.getAttribute("aria-disabled") !== "true",
      );
      const hasDone = actionBtnReady || /100%|上传完成|上传成功|重新上传|更换视频|删除/.test(uiLeafText);
      if (hasDone && !stillUploading) return true;
      await sleep(1500);
    }
    return false;
  }

  try {
    await sleep(2500);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    const { content, video, title, description, tags = [], cover, scheduledPublishTime } = data.data as VideoData;
    if (!video) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    const ignoreDraftButton = Array.from(document.querySelectorAll<HTMLElement>("button")).find(
      (b) => b.textContent?.trim() === "忽略",
    );
    if (ignoreDraftButton) {
      ignoreDraftButton.click();
      await sleep(600);
      const confirmIgnore = Array.from(document.querySelectorAll<HTMLElement>(".Modal-content button, button")).find(
        (b) => /^(确定|确认|确认忽略)$/.test(b.textContent?.trim() || ""),
      );
      if (confirmIgnore) {
        confirmIgnore.click();
        await sleep(600);
      }
    }

    const videoFile = await readMediaFile(video, video.name || "video.mp4", video.type || "video/mp4");
    if (!videoFile) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }
    const videoUploaded = await uploadVideo(videoFile);
    if (!videoUploaded) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }

    await sleep(4000);

    const titleInput = (await waitForElementOptional(
      'textarea[placeholder="标题"], textarea[placeholder*="标题"], input[placeholder="输入视频标题"], input[placeholder*="标题"]',
      12000,
    )) as HTMLInputElement | HTMLTextAreaElement | null;
    if (titleInput) {
      setNativeValue(titleInput, (title || content.slice(0, 20)).slice(0, 50));
    }

    const cleanBody = stripDuplicateTags(description || content || "", tags);
    await fillDescription(cleanBody);
    await addTags(tags).catch((err) => console.warn("知乎标签处理失败:", err));

    const uploadDone = await waitForUploadComplete();
    if (uploadDone && cover) {
      await uploadCover(cover).catch((err) => console.warn("知乎封面上传失败:", err));
    }
    const aiMarkSelected = await ensureZhihuAiVideoMarkSelected().catch((err) => {
      console.warn("知乎视频 AI 生成标记选择失败:", err);
      return false;
    });
    if (!aiMarkSelected) {
      console.warn("知乎视频未找到可点击的 AI 生成标记，会在发布弹窗出现时继续尝试。");
    }

    // 知乎视频投稿表单无原生未来排期，未来定时先保存草稿由本地队列到期触发
    if (scheduledPublishTime && scheduledPublishTime > Date.now()) {
      const saveDraftButton = Array.from(document.querySelectorAll<HTMLElement>("button, div")).find((el) =>
        /保存草稿|存草稿/.test(el.textContent?.trim() || ""),
      );
      if (saveDraftButton) {
        saveDraftButton.click();
        await sleep(1500);
      }
      return {
        postpilotPrepared: true,
        postpilotPublished: false,
        postpilotReason: "no_native_schedule_saved_draft",
      };
    }

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }
    if (!uploadDone) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    await sleep(2000);
    const publishButton = findZhihuPublishButton();
    if (!publishButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
    }

    clickElement(publishButton);
    let confirmed = false;
    let markRetries = 0;
    for (let i = 0; i < 45; i++) {
      await sleep(1000);
      if (isLoginRequired()) {
        return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
      }
      const modal = findVisibleVideoMarkModal();
      if (modal && markRetries < 4) {
        markRetries++;
        const applied = await applyAiMarkInOpenModal(modal);
        if (applied) {
          await sleep(800);
          const retryButton = findZhihuPublishButton();
          if (retryButton && !/发布中/.test(textOf(retryButton))) {
            clickElement(retryButton);
          }
        }
        continue;
      }
      const txt = document.body?.innerText || "";
      if (
        /\/zvideo\/\d+|\/pin\/\d+|\/creator\/manage/i.test(location.href) ||
        /发布成功|已发布|视频发布成功|进入审核|审核中/.test(txt) ||
        (i >= 3 &&
          !isLoginRequired() &&
          !/upload-video/i.test(location.pathname) &&
          !document.querySelector(".VideoUploadForm-submitButton")) ||
        (i >= 4 && /拖放要上传的视频文件/.test(txt) && !document.querySelector(".VideoUploadForm-submitButton"))
      ) {
        confirmed = true;
        break;
      }
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      postpilotUrl: confirmed && !/upload-video/i.test(location.pathname) ? location.href : undefined,
      postpilotReason: confirmed ? "published_confirmed" : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("知乎视频发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
