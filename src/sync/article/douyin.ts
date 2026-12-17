import type { ArticleData, SyncData } from "~sync/common";

export async function ArticleDouyin(syncData: SyncData): Promise<void> {
  const article = syncData.data as ArticleData;
  const waitFor = <T extends Element>(selector: string): Promise<T> =>
    new Promise((resolve, reject) => {
      const existing = document.querySelector<T>(selector);
      if (existing) {
        resolve(existing);
        return;
      }
      const observer = new MutationObserver(() => {
        const element = document.querySelector<T>(selector);
        if (element) {
          observer.disconnect();
          clearTimeout(timeout);
          resolve(element);
        }
      });
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Douyin article control not found: ${selector}`));
      }, 15000);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    });
  const fill = (input: HTMLInputElement, value: string) => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const title = await waitFor<HTMLInputElement>('input[placeholder="请输入文章标题，最多不超过30个字"]');
  fill(title, article.title);
  const digest = document.querySelector<HTMLInputElement>('input[placeholder^="添加内容摘要"]');
  if (digest) fill(digest, article.digest || "");
  const editor = await waitFor<HTMLElement>('div[contenteditable="true"]');
  const clipboard = new DataTransfer();
  const html = article.htmlContent || "";
  clipboard.setData("text/html", html);
  clipboard.setData("text/plain", new DOMParser().parseFromString(html, "text/html").body.textContent || "");
  editor.focus();
  editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
  editor.dispatchEvent(new Event("input", { bubbles: true }));
  editor.dispatchEvent(new Event("change", { bubbles: true }));

  if (article.cover) {
    const selector = 'input[type="file"][accept*="image"]';
    if (!document.querySelector(selector)) {
      const coverButton = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]')).find(
        (element) => /添加封面|上传封面|设置封面/.test(element.textContent || ""),
      );
      if (!coverButton) throw new Error("Douyin article cover upload control not found");
      coverButton.click();
    }
    const upload = await waitFor<HTMLInputElement>(selector);
    const response = await fetch(article.cover.url);
    if (!response.ok) throw new Error(`Douyin article cover: HTTP ${response.status}`);
    const blob = await response.blob();
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], article.cover.name, { type: article.cover.type || blob.type }));
    upload.files = transfer.files;
    upload.dispatchEvent(new Event("change", { bubbles: true }));
    upload.dispatchEvent(new Event("input", { bubbles: true }));
  }

  if (syncData.isAutoPublish === true) {
    const publish = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.trim() === "发布",
    );
    if (!publish || publish.disabled) throw new Error("Douyin article publish control not ready; review the draft");
    publish.click();
  }
}
