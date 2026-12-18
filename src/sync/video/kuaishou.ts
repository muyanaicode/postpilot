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
    const seconds = String(date.getSeconds()).padStart(2, "0");
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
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
    const dismissDraftBtn = Array.from(document.querySelectorAll<HTMLElement>("button, span")).find((el) => {
      const txt = el.textContent?.trim() || "";
      return txt === "放弃" || txt === "暂不恢复";
    });
    if (dismissDraftBtn) {
      dismissDraftBtn.click();
      await sleep(600);
    }

    const fileInput = ((await waitForElement(
      'input[type="file"][accept*="video"], input[type="file"][accept*="mp4"], input[type="file"][accept*=".mp4"], input[type="file"][accept*=".mov"]',
      12000,
    ).catch(() => null)) ||
      (await waitForElement('input[type="file"]', 6000).catch(() => null))) as HTMLInputElement | null;
    if (!fileInput || !video) return false;
    await sleep(800);

    const response = await fetchMedia(video);
    if (!response.ok) return false;
    const videoBlob = await response.blob();
    const file = new File([videoBlob], video.name, { type: video.type || videoBlob.type || "video/mp4" });

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(3500);
    if (
      !document.querySelector(
        'div[contenteditable="true"], div[contenteditable="plaintext-only"], textarea[placeholder*="作品描述"]',
      ) &&
      !hasRateLimitOrCaptcha()
    ) {
      const dropDt = new DataTransfer();
      dropDt.items.add(file);
      const dropTarget = fileInput.parentElement || document.body;
      dropTarget.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dropDt }));
      dropTarget.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dropDt }));
      dropTarget.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dropDt }));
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

    const response = await fetchMedia(cover);
    if (!response.ok) return;
    const coverBlob = await response.blob();
    const file = new File([coverBlob], cover.name, { type: cover.type || coverBlob.type || "image/jpeg" });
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

  async function waitForUploadComplete(timeout = 180000): Promise<"done" | "daily_quota" | "captcha" | "timeout"> {
    const start = Date.now();
    let sawNonZeroProgress = false;
    while (Date.now() - start < timeout) {
      if (hasDailyLimitReached()) return "daily_quota";
      if (hasRateLimitOrCaptcha()) return "captcha";
      const progressNodes = Array.from(
        document.querySelectorAll<HTMLElement>('[class*="progress"], .ant-progress-text, [role="progressbar"]'),
      );
      const scopedText = progressNodes.map((n) => n.textContent || "").join(" ");
      const pctMatch = scopedText.match(/(\d{1,3})%/);
      const pct = pctMatch ? Number.parseInt(pctMatch[1], 10) : -1;
      if (pct > 0) sawNonZeroProgress = true;

      const bodyTxt = document.body?.innerText || "";
      const hasPreview =
        /上传成功|重新上传|替换视频|更换视频/.test(bodyTxt) ||
        Boolean(document.querySelector("video[src], video source[src]"));
      const stillUploading = pct >= 0 && pct < 100;

      if (hasPreview && !stillUploading) return "done";

      // Fail fast after 45s if background tab upload stays stuck at 0% with no video preview
      if (!sawNonZeroProgress && !hasPreview && Date.now() - start >= 45_000) {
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

    const contentEditor = (await waitForElement(
      'div[contenteditable="true"], div[contenteditable="plaintext-only"], textarea[placeholder*="作品描述"]',
      20000,
    ).catch(() => null)) as HTMLDivElement | null;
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
    const bodyText = cleanTitle && !rawBody.startsWith(cleanTitle) ? `${cleanTitle}\n${rawBody}` : rawBody;
    const tagSuffix = limitedTags.map((tag) => `#${tag}`).join(" ");
    const formattedContent = [bodyText, tagSuffix].filter(Boolean).join("\n");

    contentEditor.click();
    await sleep(500);
    contentEditor.focus();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData?.setData("text/plain", formattedContent);
    contentEditor.dispatchEvent(pasteEvent);
    await sleep(1000);
    contentEditor.blur();

    if (cover) {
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

    const uploadState = await waitForUploadComplete();

    if (uploadState === "daily_quota") {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "daily_quota_reached" };
    }
    if (uploadState === "captcha") {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "captcha_required" };
    }
    if (data.isAutoPublish !== true) {
      return { postpilotPrepared: true, postpilotPublished: false };
    }
    if (uploadState !== "done") {
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "upload_timeout" };
    }

    await sleep(2000);
    const findPublishButton = (): HTMLElement | null => {
      const isVisible = (el: HTMLElement) => {
        if (el.offsetParent === null) return false;
        const rect = el.getBoundingClientRect();
        return rect.width >= 32 && rect.height >= 24;
      };
      const isEnabled = (el: HTMLElement) =>
        !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true";
      const labelRe = /^(?:发布|定时发布|发布作品|确认发布)$/;

      const primaryBtns = Array.from(
        document.querySelectorAll<HTMLElement>(
          'button.ant-btn-primary, button[class*="primary"], div[class*="button-primary"], div[class*="btn-primary"]',
        ),
      ).filter((el) => isVisible(el) && isEnabled(el) && labelRe.test((el.textContent || "").trim()));
      if (primaryBtns.length > 0) return primaryBtns[primaryBtns.length - 1];

      const regularBtns = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]')).filter(
        (el) => isVisible(el) && isEnabled(el) && labelRe.test((el.textContent || "").trim()),
      );
      if (regularBtns.length > 0) return regularBtns[regularBtns.length - 1];

      const divBtns = Array.from(
        document.querySelectorAll<HTMLElement>('div[class*="btn"], div[class*="button"]'),
      ).filter(
        (el) =>
          isVisible(el) && isEnabled(el) && el.children.length <= 2 && labelRe.test((el.textContent || "").trim()),
      );
      return divBtns.length > 0 ? divBtns[divBtns.length - 1] : null;
    };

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
      if (/article\/manage|content\/manage|发布成功|定时发布成功|已设置定时|作品管理/i.test(location.href + txt)) {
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
