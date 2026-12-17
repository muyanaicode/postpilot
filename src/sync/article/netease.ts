import TurndownService from "turndown";
import { renderMarkdown } from "~postpilot/markup";
import type { ArticleData, FileData, SyncData } from "~sync/common";

interface WemediaAccount {
  wemediaId: string;
  realUserId: string;
}

/**
 * 网易号文章发布(experimental,待线上验证)
 *
 * 参考实现为「API 优先」:先调 /wemedia/article/status/api/publishV2.do 存草稿,
 * 拿到 articleId 后(非自动发布时)跳转预览页;接口失败才回退 DOM 填充。
 *
 * 参考实现把 wemediaId / realUserId 写死成作者自己的账号,这里改为读取当前登录账号:
 * 优先 URL 查询参数(站点自身构建内部链接时也是读这个参数),
 * 其次 /wemedia/navinfo.do(站点自身也是用该接口的返回填充 wemediaId/realUserId)。
 * 两者都拿不到时跳过草稿接口,只走 DOM 路径。
 */
export async function ArticleNetease(data: SyncData) {
  const articleData = data.data as ArticleData;

  const WEMEDIA_ORIGIN = "https://mp.163.com";

  function waitForElement(selector: string, timeout = 15000): Promise<Element> {
    return new Promise((resolve, reject) => {
      const exist = document.querySelector(selector);
      if (exist) {
        resolve(exist);
        return;
      }
      const observer = new MutationObserver(() => {
        const found = document.querySelector(selector);
        if (found) {
          observer.disconnect();
          resolve(found);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => {
        observer.disconnect();
        reject(new Error(`元素 "${selector}" 在 ${timeout}ms 内未出现`));
      }, timeout);
    });
  }

  function sleep(ms: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    return promise;
  }

  // 参考实现的 getCanonicalMarkdown:优先用 markdown 原文,否则把 HTML 转成 markdown
  function getCanonicalMarkdown(article: ArticleData): string {
    if (article.markdownContent?.trim()) {
      return article.markdownContent;
    }
    const turndownService = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
    return turndownService.turndown(article.htmlContent || "");
  }

  // 参考实现的正文预处理:markdown -> 纯 HTML,再把 h1-h4/h6 降级为 h5,最后折叠标签间空白
  function prepareContent(): string {
    const doc = new DOMParser().parseFromString(renderMarkdown(getCanonicalMarkdown(articleData)), "text/html");
    for (const heading of Array.from(doc.querySelectorAll("h1,h2,h3,h4,h6"))) {
      const h5 = doc.createElement("h5");
      h5.innerHTML = heading.innerHTML;
      heading.parentNode?.replaceChild(h5, heading);
    }
    return doc.body.innerHTML.replace(/>\s+</g, "><");
  }

  // 读取当前登录账号(参考实现是硬编码,这里从页面/账号接口取)
  async function getWemediaAccount(): Promise<WemediaAccount | null> {
    const fromUrl = new URLSearchParams(window.location.href.split("?")[1] || "").get("wemediaId") || "";

    try {
      const response = await fetch(`${WEMEDIA_ORIGIN}/wemedia/navinfo.do`, {
        method: "GET",
        credentials: "include",
      });
      if (response.ok) {
        const result = await response.json();
        const payload = result?.data && typeof result.data === "object" ? result.data : result;
        const wemediaId: string = payload?.wemediaId || fromUrl;
        const realUserId: string = payload?.realUserId || "";
        if (wemediaId) {
          return { wemediaId, realUserId };
        }
      }
    } catch (error) {
      console.error("网易号:读取账号信息失败:", error);
    }

    if (fromUrl) {
      return { wemediaId: fromUrl, realUserId: "" };
    }
    return null;
  }

  // 正文图片重新上传到网易号图床(参考实现:同一接口 + from/logotext 参数)
  async function uploadImage(fileInfo: FileData | undefined, account: WemediaAccount): Promise<string | null> {
    if (!fileInfo?.url) return null;

    const uploadUrl = new URL(`${WEMEDIA_ORIGIN}/api/v3/upload/picupload`);
    uploadUrl.searchParams.set("_", Date.now().toString());
    uploadUrl.searchParams.set("wemediaId", account.wemediaId);
    uploadUrl.searchParams.set("realUserId", account.realUserId);

    const blob = await (await fetch(fileInfo.url)).blob();
    const file = new File([blob], fileInfo.name, { type: fileInfo.type });

    const formData = new FormData();
    formData.append("file", file);
    formData.append("from", "neteasecode_mp");
    formData.append("logotext", "网易号");

    try {
      const response = await fetch(uploadUrl.toString(), {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const result = await response.json();
      if (result?.data?.url) {
        return result.data.url;
      }
    } catch (error) {
      console.error("网易号:图片上传失败:", error);
    }
    return null;
  }

  // 正文图片逐个替换(参考实现:匹配不到 FileData 或上传失败时保留原 src)
  async function replaceContentImages(
    content: string,
    imageDatas: FileData[],
    account: WemediaAccount,
  ): Promise<string> {
    const doc = new DOMParser().parseFromString(content, "text/html");
    const images = Array.from(doc.getElementsByTagName("img"));

    for (let index = 0; index < images.length; index++) {
      const img = images[index];
      console.log(`正在上传第 ${index + 1}/${images.length} 张图片`);
      const src = img.getAttribute("src");
      if (!src) continue;

      const fileInfo = imageDatas.find((item) => item.url === src);
      const uploadedUrl = await uploadImage(fileInfo, account);
      if (uploadedUrl) {
        img.setAttribute("src", uploadedUrl);
      }
    }

    return doc.body.innerHTML;
  }

  // 存草稿接口:成功时从 "articleId=xxx&..." 中取 articleId
  async function saveDraft(content: string, account: WemediaAccount): Promise<string | null> {
    const draftUrl = new URL(`${WEMEDIA_ORIGIN}/wemedia/article/status/api/publishV2.do`);
    draftUrl.searchParams.set("_", Date.now().toString());
    draftUrl.searchParams.set("wemediaId", account.wemediaId);
    draftUrl.searchParams.set("realUserId", account.realUserId);

    const formData = new FormData();
    formData.append("wemediaId", account.wemediaId);
    formData.append("articleId", "-1");
    formData.append("title", articleData.title?.slice(0, 64) || "");
    formData.append("content", content || "");
    formData.append("cover", "auto");
    formData.append("operation", "saveDraft");
    formData.append("scheduled", "0");
    formData.append("ursToken", "");
    formData.append("onlineState", "2");
    formData.append("picUrl", "");
    formData.append("original", "0");
    formData.append("subjectId", "");

    const response = await fetch(draftUrl.toString(), {
      method: "POST",
      body: formData,
      credentials: "include",
    });
    const result = await response.json();
    if (result.code === 1) {
      return result.data.split("&")[0].split("=")[1];
    }
    return null;
  }

  // DOM 回退路径:标题 + 正文 paste + 封面自动 + 门控发布
  async function fillByDom(content: string): Promise<void> {
    await waitForElement('textarea[placeholder="请输入标题 (5~64个字)"]');
    await sleep(1000);

    const titleInput = document.querySelector(
      'textarea[placeholder="请输入标题 (5~64个字)"]',
    ) as HTMLTextAreaElement | null;
    if (titleInput) {
      titleInput.value = articleData.title || "";
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      titleInput.dispatchEvent(new Event("change", { bubbles: true }));
    }

    // 正文:网易号使用 Draft.js 编辑器(data-contents),通过 paste 注入 HTML
    const editor = (await waitForElement('div[data-contents="true"]')) as HTMLElement;
    if (!editor) {
      console.error("网易号:未找到正文编辑器");
      return;
    }
    editor.focus();
    const paste = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    paste.clipboardData?.setData("text/html", content);
    editor.dispatchEvent(paste);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(5000);

    // 封面设为"自动"
    const autoCover = Array.from(document.querySelectorAll("span.ne-switch-base-label-text")).find(
      (span) => span.textContent === "自动",
    ) as HTMLElement | undefined;
    autoCover?.click();
    await sleep(3000);

    // 仅在用户开启自动发布时点击"发布";否则留给用户手动确认
    const publishButton = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "发布",
    ) as HTMLButtonElement | undefined;
    if (publishButton && data.isAutoPublish === true) {
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
    }
  }

  try {
    const preparedContent = prepareContent();
    const account = await getWemediaAccount();

    if (account) {
      let articleId: string | null = null;
      try {
        const content = await replaceContentImages(preparedContent, articleData.images || [], account);
        articleId = await saveDraft(content, account);
      } catch (error) {
        console.error("网易号:草稿接口发布失败:", error);
      }

      if (articleId) {
        // 参考实现:自动发布时不跳转,由用户在后台继续处理
        if (!data.isAutoPublish) {
          window.location.href = `https://mp.163.com/subscribe_v4/index.html#/article-publish/${articleId}?option=editDraft`;
        }
        return;
      }
      console.debug("网易号:草稿接口未返回 articleId,回退 DOM 发布");
    } else {
      console.debug("网易号:未取到当前账号的 wemediaId,跳过草稿接口,仅走 DOM 路径");
    }

    await fillByDom(preparedContent);
  } catch (error) {
    console.error("网易号文章发布出错:", error);
  }
}
