import type { ArticleData, SyncData } from "../common";

// Substack Article - 长文章发布 (zero runtime imports for chrome.scripting.executeScript compatibility)
export async function ArticleSubstack(data: SyncData) {
  const articleData = data.data as ArticleData;

  function escapeHtml(raw: string): string {
    return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function renderInline(raw: string): string {
    let out = escapeHtml(raw);
    out = out.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<img src="$2" alt="$1" />');
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
    out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return out;
  }

  function renderMarkdownInline(md: string): string {
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    const blocks: string[] = [];
    let inCode = false;
    let codeBuf: string[] = [];
    let listTag: "ul" | "ol" | null = null;
    let listItems: string[] = [];
    let paraBuf: string[] = [];

    const flushPara = () => {
      if (paraBuf.length === 0) return;
      blocks.push(`<p>${renderInline(paraBuf.join("<br />"))}</p>`);
      paraBuf = [];
    };
    const flushList = () => {
      if (!listTag || listItems.length === 0) return;
      blocks.push(`<${listTag}>${listItems.map((it) => `<li>${renderInline(it)}</li>`).join("")}</${listTag}>`);
      listTag = null;
      listItems = [];
    };

    for (const line of lines) {
      if (/^```/.test(line.trim())) {
        flushPara();
        flushList();
        if (!inCode) {
          inCode = true;
          codeBuf = [];
        } else {
          blocks.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
          inCode = false;
          codeBuf = [];
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(line);
        continue;
      }
      const trimmed = line.trim();
      if (!trimmed) {
        flushPara();
        flushList();
        continue;
      }
      const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        flushPara();
        flushList();
        const level = heading[1].length;
        blocks.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
        continue;
      }
      if (/^>\s?/.test(trimmed)) {
        flushPara();
        flushList();
        blocks.push(`<blockquote><p>${renderInline(trimmed.replace(/^>\s?/, ""))}</p></blockquote>`);
        continue;
      }
      const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
      if (ulMatch) {
        flushPara();
        if (listTag !== "ul") flushList();
        listTag = "ul";
        listItems.push(ulMatch[1]);
        continue;
      }
      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        flushPara();
        if (listTag !== "ol") flushList();
        listTag = "ol";
        listItems.push(olMatch[1]);
        continue;
      }
      flushList();
      paraBuf.push(trimmed);
    }
    if (inCode) blocks.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
    flushPara();
    flushList();
    return blocks.join("\n");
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
    // 正文以 Markdown 为准渲染为 HTML(参考实现: getCanonicalMarkdown + renderPlainHtml)
    const markdown = articleData.markdownContent?.trim();
    const content = markdown ? renderMarkdownInline(markdown) : articleData.htmlContent || "";

    // 等待标题输入框出现
    await waitForElement("textarea#post-title");
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // 填写标题
    const titleInput = document.querySelector("textarea#post-title") as HTMLTextAreaElement;
    if (titleInput) {
      titleInput.value = articleData.title || "";
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      titleInput.dispatchEvent(new Event("change", { bubbles: true }));
      console.debug("已填入标题:", articleData.title);
    }

    // 编辑器:参考实现直接取第一个 contenteditable,取不到即中止
    const editor = document.querySelector('div[contenteditable="true"]') as HTMLDivElement;
    if (!editor) {
      console.debug("未找到编辑器元素");
      return;
    }

    // 聚焦编辑器并粘贴内容
    editor.focus();

    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: new DataTransfer(),
    });
    pasteEvent.clipboardData.setData("text/html", content);
    editor.dispatchEvent(pasteEvent);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    console.debug("已填入文章内容");

    // 上传封面图片:参考实现找不到封面输入框即中止(含后续发布)
    const fileInput = document.querySelector("input#cover-file") as HTMLInputElement;
    if (!fileInput) {
      console.debug("未找到封面上传元素");
      return;
    }

    if (articleData.cover?.url) {
      try {
        console.debug("正在上传封面图片:", articleData.cover.name);
        const response = await fetch(articleData.cover.url);
        const arrayBuffer = await response.arrayBuffer();
        const coverFile = new File([arrayBuffer], articleData.cover.name, { type: articleData.cover.type });

        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(coverFile);

        if (dataTransfer.files.length > 0) {
          fileInput.files = dataTransfer.files;
          fileInput.dispatchEvent(new Event("change", { bubbles: true }));
          fileInput.dispatchEvent(new Event("input", { bubbles: true }));
          console.debug("封面图片上传操作完成");
          await new Promise((resolve) => setTimeout(resolve, 3000));
        }
      } catch (error) {
        console.error("上传封面图片失败:", error);
      }
    }

    // 查找发布按钮
    const publishButton = document.querySelector(
      "div.button_publish.item.editor-btn.editor-main-btn",
    ) as HTMLDivElement | null;

    if (publishButton && data.isAutoPublish) {
      console.debug("自动发布已启用，点击发布按钮");
      publishButton.dispatchEvent(new Event("click", { bubbles: true }));
      return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "publish_unconfirmed" };
    }
    console.debug('未找到"发布"按钮或未开启自动发布');
    return { postpilotPrepared: true, postpilotPublished: false, postpilotReason: "draft_prepared" };
  } catch (error) {
    console.error("Substack 文章发布过程中出错:", error);
    return { postpilotPrepared: false, postpilotPublished: false, postpilotReason: "publish_failed" };
  }
}
