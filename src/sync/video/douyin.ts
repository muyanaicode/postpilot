import type { FileData, SyncData, VideoData } from "../common";

export async function VideoDouyin(data: SyncData) {
  function formatDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${year}-${month}-${day} ${hours}:${minutes}`;
  }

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

  function stripDuplicateTags(text: string, tags?: string[]): string {
    if (!tags?.length || !text) return text;
    let cleaned = text;
    for (const raw of tags) {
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
    if (/\/login|passport\.douyin/i.test(location.href)) return true;
    const hasFileInput = Boolean(document.querySelector("input[type=file]"));
    if (hasFileInput) return false;
    return /扫码登录|验证码登录|我是创作者/.test(document.body?.innerText || "");
  }

  function hasCaptchaOrSms(): boolean {
    const txt = document.body?.innerText || "";
    return Boolean(
      document.querySelector(".captcha_verify_container, #captcha_container, [class*='secsdk-captcha']") ||
        /接收短信验证码|安全验证|身份验证|请完成验证/.test(txt),
    );
  }

  function waitForElement(selector: string, timeout = 15000): Promise<Element> {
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

  async function uploadVideo(file: File): Promise<boolean> {
    const fileInput =
      document.querySelector<HTMLInputElement>(
        'input[type="file"][accept*="video"], input[type="file"][accept*="mp4"]',
      ) || ((await waitForElement("input[type=file]").catch(() => null)) as HTMLInputElement | null);
    if (!fileInput) return false;

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  async function waitForUploadComplete(timeout = 300000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (hasCaptchaOrSms()) return false;
      const bodyText = document.body?.innerText || "";
      const hasPreview = Boolean(document.querySelector("video")) || /重新上传|检测通过|上传成功/.test(bodyText);
      const stillUploading = /上传中\s*\d+%|正在上传/.test(bodyText);
      if (hasPreview && !stillUploading) return true;
      await sleep(1500);
    }
    return false;
  }

  async function isLandscapeVideo(videoFile: File | undefined): Promise<boolean> {
    if (!videoFile) return false;
    const objUrl = URL.createObjectURL(videoFile);
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.src = objUrl;
    try {
      for (let i = 0; i < 20; i++) {
        if (probe.videoWidth > 0 || probe.error) break;
        await sleep(150);
      }
      const { videoWidth, videoHeight } = probe;
      if (!videoWidth || !videoHeight) return false;
      return videoWidth > videoHeight;
    } finally {
      probe.removeAttribute("src");
      URL.revokeObjectURL(objUrl);
    }
  }

  function findCoverSlotButton(container: HTMLElement, slot: 0 | 1): HTMLElement | null {
    const base = container.firstChild?.firstChild as HTMLElement | null | undefined;
    if (!base) return null;
    const node =
      slot === 1
        ? (base.nextSibling?.firstChild as HTMLElement | null | undefined)
        : (base.firstChild as HTMLElement | null | undefined);
    return node ?? null;
  }

  async function uploadCoverToSlot(cover: FileData, slot: 0 | 1): Promise<boolean> {
    const coverUploadContainer = (await waitForElement("div.content-upload-new", 4000).catch(
      () => null,
    )) as HTMLElement | null;
    let coverUploadButton = coverUploadContainer ? findCoverSlotButton(coverUploadContainer, slot) : null;
    if (!coverUploadButton) {
      const chooseTriggers = Array.from(document.querySelectorAll<HTMLElement>("div, span, button")).filter(
        (el) =>
          el.children.length === 0 && (el.textContent?.trim() === "选择封面" || el.textContent?.trim() === "编辑封面"),
      );
      coverUploadButton = chooseTriggers[slot] ?? chooseTriggers[0] ?? null;
    }
    if (!coverUploadButton) return false;

    coverUploadButton.click();
    await sleep(1200);

    const hiddenInputs = document.querySelectorAll<HTMLInputElement>(
      'input[type="file"].semi-upload-hidden-input, .semi-modal input[type="file"][accept*="image"]',
    );
    const fileInput = hiddenInputs[hiddenInputs.length - 1];
    if (!fileInput || (cover.type && !cover.type.includes("image/"))) return false;

    const response = await fetchMedia(cover);
    if (!response.ok) return false;
    const coverBlob = await response.blob();
    const imageFile = new File([coverBlob], cover.name, { type: cover.type || coverBlob.type || "image/jpeg" });

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(imageFile);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));

    await sleep(3000);

    const doneButton =
      Array.from(document.querySelectorAll<HTMLButtonElement>("button.semi-button.semi-button-primary")).find(
        (button) => button.textContent?.trim() === "完成",
      ) ||
      Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent?.trim() === "完成",
      );
    if (!doneButton) return false;
    doneButton.click();
    return true;
  }

  try {
    await sleep(1000);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }
    if (hasCaptchaOrSms()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "captcha_required" };
    }

    const { content, video, title, tags, cover, horizontalCover, verticalCover, description, scheduledPublishTime } =
      data.data as VideoData;

    if (!video) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    // Dismiss stale-draft modal if present ("你还有上次未发布的视频，是否继续编辑？ 继续编辑 / 放弃")
    if (/未发布的视频|是否继续编辑/.test(document.body?.innerText || "")) {
      const discardBtn = Array.from(document.querySelectorAll<HTMLElement>("button, span, div")).find((el) =>
        /^(放弃|暂不恢复|取消)$/.test(el.textContent?.trim() || ""),
      );
      if (discardBtn) {
        discardBtn.click();
        await sleep(800);
      }
    }

    const response = await fetchMedia(video);
    if (!response.ok) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }
    const videoBlob = await response.blob();
    const videoFile = new File([videoBlob], video.name, { type: video.type || videoBlob.type || "video/mp4" });
    if (!(await uploadVideo(videoFile))) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }

    await sleep(1000);

    const titleInput = (await waitForElement('input[placeholder*="作品标题"]').catch(
      () => null,
    )) as HTMLInputElement | null;
    if (!titleInput) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }
    setNativeValue(titleInput, (title || "").slice(0, 30));

    const contentEditor =
      ((await waitForElement(
        'div.zone-container.editor-kit-container.editor.editor-comp-publish[contenteditable="true"]',
        5000,
      ).catch(() => null)) as HTMLDivElement | null) ||
      document.querySelector<HTMLDivElement>(
        '.editor-kit-container [contenteditable="true"], div[contenteditable="true"]',
      );
    if (contentEditor) {
      contentEditor.focus();
      const cleanBody = stripDuplicateTags(description || content || "", tags);
      if (cleanBody) {
        const contentPasteEvent = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: new DataTransfer(),
        });
        contentPasteEvent.clipboardData.setData("text/plain", `${cleanBody}\n`);
        contentEditor.dispatchEvent(contentPasteEvent);
      }

      if (tags && tags.length > 0) {
        const tagsToSync = tags.slice(0, 5);
        for (const tag of tagsToSync) {
          contentEditor.focus();
          const pasteEvent = new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData: new DataTransfer(),
          });
          pasteEvent.clipboardData.setData("text/plain", `#${tag}`);
          contentEditor.dispatchEvent(pasteEvent);
          contentEditor.dispatchEvent(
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
    }

    const verticalCoverImage = verticalCover || cover;
    if (verticalCoverImage || horizontalCover) {
      const isLandscape = await isLandscapeVideo(videoFile);
      const ordered: Array<{ file: FileData; slot: 0 | 1 }> = isLandscape
        ? [
            ...(horizontalCover ? [{ file: horizontalCover, slot: 0 as const }] : []),
            ...(verticalCoverImage ? [{ file: verticalCoverImage, slot: 1 as const }] : []),
          ]
        : [
            ...(verticalCoverImage ? [{ file: verticalCoverImage, slot: 0 as const }] : []),
            ...(horizontalCover ? [{ file: horizontalCover, slot: 1 as const }] : []),
          ];

      for (const { file, slot } of ordered) {
        await sleep(1500);
        await uploadCoverToSlot(file, slot);
      }
    }

    if (scheduledPublishTime && scheduledPublishTime > Date.now()) {
      await sleep(1500);
      const scheduledEl =
        Array.from(document.querySelectorAll<HTMLElement>("label, span, div")).find(
          (el) => el.children.length === 0 && el.textContent?.trim() === "定时发布",
        ) ||
        Array.from(document.querySelectorAll<HTMLElement>("label")).find((el) => el.textContent?.includes("定时发布"));
      if (scheduledEl) {
        const clickTarget =
          scheduledEl.parentElement?.querySelector<HTMLElement>('input[type="checkbox"], input[type="radio"]') ||
          scheduledEl;
        clickTarget.click();
        await sleep(800);
        const publishTimeInput = document.querySelector(
          'input[format="yyyy-MM-dd HH:mm"], input[placeholder="日期和时间"], input[placeholder*="日期"], input[placeholder*="时间"]',
        ) as HTMLInputElement | null;
        if (publishTimeInput) {
          if (publishTimeInput.readOnly) publishTimeInput.removeAttribute("readonly");
          setNativeValue(publishTimeInput, formatDate(new Date(scheduledPublishTime)));
          publishTimeInput.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }),
          );
          publishTimeInput.blur();
        }
      }
    }

    const uploadDone = await waitForUploadComplete();

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    if (hasCaptchaOrSms()) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
    }
    if (!uploadDone) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    await sleep(1500);
    const publishButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) =>
        (button.textContent?.trim() === "发布" || button.textContent?.trim() === "定时发布") && !button.disabled,
    );
    if (!publishButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
    }

    publishButton.click();
    let confirmed = false;
    for (let i = 0; i < 20; i++) {
      await sleep(1000);
      if (hasCaptchaOrSms()) {
        return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
      }
      const txt = document.body?.innerText || "";
      if (/content\/manage|发布成功|定时发布成功|作品管理/i.test(location.href + txt)) {
        confirmed = true;
        break;
      }
    }

    return {
      postpilotPrepared: true,
      postpilotPublished: confirmed,
      postpilotUrl: confirmed ? location.href : undefined,
      postpilotReason: confirmed
        ? scheduledPublishTime && scheduledPublishTime > Date.now()
          ? "scheduled_confirmed"
          : "published_confirmed"
        : "publish_unconfirmed",
    };
  } catch (error) {
    console.error("DouyinVideo 发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
