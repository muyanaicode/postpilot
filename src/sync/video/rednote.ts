import type { FileData, SyncData, VideoData } from "../common";

export async function VideoRednote(data: SyncData) {
  const { content, video, title, tags, cover, description, scheduledPublishTime } = data.data as VideoData;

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

  function isLoginRequired(): boolean {
    return /\/login/i.test(location.href) || /短信登录|扫码登录/.test(document.body?.innerText || "");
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

  async function uploadVideo(): Promise<boolean> {
    const fileInput = (await waitForElement('input[type="file"]').catch(() => null)) as HTMLInputElement | null;
    if (!fileInput || !video) return false;

    const response = await fetchMedia(video);
    if (!response.ok) return false;
    const videoBlob = await response.blob();
    const file = new File([videoBlob], video.name, { type: video.type || videoBlob.type || "video/mp4" });

    const uploadButton = document.querySelector("button.upload-button") as HTMLElement | null;
    if (uploadButton) {
      const originalClick = fileInput.click.bind(fileInput);
      fileInput.click = () => {};
      const blockClick = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
      };
      fileInput.addEventListener("click", blockClick, true);
      uploadButton.click();
      await sleep(2500);
      fileInput.click = originalClick;
      fileInput.removeEventListener("click", blockClick, true);
    }

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(2000);
    return true;
  }

  async function setScheduledPublishTime(ts: number): Promise<void> {
    const switchSim = document.querySelector<HTMLElement>(".post-time-wrapper .d-switch-simulator");
    const switchCheckbox = document.querySelector<HTMLInputElement>('.post-time-wrapper input[type="checkbox"]');
    if (switchSim) {
      const isChecked = switchSim.classList.contains("checked") || Boolean(switchCheckbox?.checked);
      if (!isChecked) {
        switchSim.click();
        await sleep(700);
      }
    } else {
      const scheduledEl =
        Array.from(document.querySelectorAll<HTMLElement>("label")).find((label) =>
          label.textContent?.includes("定时发布"),
        ) ||
        Array.from(document.querySelectorAll<HTMLElement>("span, div")).find(
          (el) => el.children.length === 0 && el.textContent?.trim() === "定时发布",
        );
      if (scheduledEl) {
        const clickTarget =
          scheduledEl.querySelector<HTMLElement>('input[type="radio"], input[type="checkbox"]') || scheduledEl;
        clickTarget.click();
        await sleep(700);
      }
    }

    const publishTimeInput = document.querySelector(
      '.post-time-wrapper input.d-text, .date-picker-container input[type="text"], input[placeholder="选择日期和时间"], input[placeholder*="选择日期"], input[placeholder*="时间"]',
    ) as HTMLInputElement | null;
    if (publishTimeInput) {
      const formattedTime = formatDate(new Date(ts));
      if (publishTimeInput.readOnly) publishTimeInput.removeAttribute("readonly");
      setNativeValue(publishTimeInput, formattedTime);
      publishTimeInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }),
      );
      await sleep(300);
      publishTimeInput.blur();
    }
  }

  async function uploadCover(coverFile: NonNullable<VideoData["cover"]>): Promise<boolean> {
    const coverUploadTrigger = document.querySelector(
      "div.noCover.uploadCover, div.uploadCover, div.upload-cover, div.cover-plugin-title, div.cover-plugin-preview .default",
    ) as HTMLElement | null;
    if (!coverUploadTrigger) return false;
    coverUploadTrigger.click();

    const fileInputSelector = "input[accept='image/png, image/jpeg, image/*'], input[type='file'][accept*='image']";
    const fileInput = (await waitForElement(fileInputSelector, 10000).catch(() => null)) as HTMLInputElement | null;
    if (!fileInput || (coverFile.type && !coverFile.type.includes("image/"))) return false;

    const response = await fetchMedia(coverFile);
    if (!response.ok) return false;
    const coverBlob = await response.blob();
    const file = new File([coverBlob], coverFile.name, { type: coverFile.type || coverBlob.type || "image/jpeg" });

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    if (dataTransfer.files.length === 0) return false;

    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(3000);

    const doneButton = Array.from(document.querySelectorAll<HTMLElement>("button, span")).find(
      (btn) => btn.textContent?.trim() === "确定" || btn.textContent?.trim() === "完成",
    );
    if (doneButton) {
      doneButton.click();
      return true;
    }
    return false;
  }

  function findXhsPublishButton(): HTMLElement | null {
    const host = document.querySelector("xhs-publish-btn") as HTMLElement | null;
    const gChrome = (
      globalThis as unknown as {
        chrome?: { dom?: { openOrClosedShadowRoot?: (el: HTMLElement) => ShadowRoot | null } };
      }
    ).chrome;
    const shadow =
      host?.shadowRoot ||
      (host && gChrome?.dom?.openOrClosedShadowRoot ? gChrome.dom.openOrClosedShadowRoot(host) : null);
    if (host && shadow) {
      if (host.getAttribute("submit-disabled") === "true") return null;
      const shadowBtn = Array.from(
        shadow.querySelectorAll<HTMLElement>("button.ce-btn.bg-red, button, [role=button], [class*=submit]"),
      ).find(
        (el) =>
          /^(发布|定时发布|立即发布)$/.test(el.textContent?.trim() || "") &&
          el.getAttribute("aria-disabled") !== "true" &&
          !(el as HTMLButtonElement).disabled,
      );
      if (shadowBtn) return shadowBtn;
    }
    return (
      Array.from(document.querySelectorAll<HTMLElement>("button, .publishBtn, [class*='publish-btn']")).find(
        (button) =>
          /^(发布|定时发布|立即发布)$/.test(button.textContent?.trim() || "") &&
          button.getAttribute("aria-disabled") !== "true" &&
          !(button as HTMLButtonElement).disabled,
      ) ?? null
    );
  }

  async function waitForUploadComplete(timeout = 600000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const txt = document.body?.innerText || "";
      const hasFinish = /重新上传|上传成功|检测通过|检测为高清视频/.test(txt);
      const stillUploading = /上传中|转码中/.test(txt);
      const publishBtn = findXhsPublishButton();
      if ((hasFinish || publishBtn) && !stillUploading) return true;
      await sleep(1500);
    }
    return false;
  }

  try {
    await sleep(1000);
    if (isLoginRequired()) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "login_required" };
    }

    await waitForElement('span[class="title"], input[type="file"]', 12000);
    await sleep(800);

    if (!(await uploadVideo())) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }

    const titleInput = (await waitForElement(
      'input[placeholder*="标题"], input.d-text, input[type="text"]',
      20000,
    ).catch(() => null)) as HTMLInputElement | null;
    if (!titleInput) {
      return {
        postpilotPrepared: false,
        postpilotPublished: false,
        postpilotReason: isLoginRequired() ? "login_required" : "upload_failed",
      };
    }
    await sleep(800);
    setNativeValue(titleInput, (title || "").slice(0, 20));

    const editor = document.querySelector('div[contenteditable="true"]') as HTMLElement | null;
    if (!editor) {
      return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
    }

    editor.focus();
    const cleanBody = stripDuplicateTags(description || content || "", tags);
    const tagsText = (tags || [])
      .slice(0, 10)
      .map((tag) => `#${tag}`)
      .join(" ");
    const combined = [cleanBody, tagsText].filter(Boolean).join("\n");
    const contentPasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    contentPasteEvent.clipboardData.setData("text/plain", combined);
    editor.dispatchEvent(contentPasteEvent);
    await sleep(800);
    editor.blur();

    if (cover) {
      await uploadCover(cover).catch((err) => console.warn("小红书封面上传失败:", err));
    }

    if (scheduledPublishTime && scheduledPublishTime > Date.now()) {
      await sleep(1500);
      await setScheduledPublishTime(scheduledPublishTime);
    }

    const uploadDone = await waitForUploadComplete();

    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }

    if (!uploadDone) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    let publishButton = findXhsPublishButton();
    for (let i = 0; i < 45; i++) {
      publishButton = findXhsPublishButton();
      if (publishButton) break;
      await sleep(1500);
    }

    if (!publishButton) {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
    }

    publishButton.click();
    let confirmed = false;
    for (let i = 0; i < 20; i++) {
      await sleep(1000);
      const txt = document.body?.innerText || "";
      if (/note-manager|发布成功|定时发布成功/i.test(location.href + txt)) {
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
    console.error("RednoteVideo 发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "upload_failed" };
  }
}
