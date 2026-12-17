import { Marked } from "marked";

const HTML_ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => HTML_ENTITIES[character]);

const markdown = new Marked({
  gfm: true,
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      if (!/^(https?:|mailto:|#|\/)/i.test(href)) return text;
      return `<a href="${escapeHtml(href)}"${title ? ` title="${escapeHtml(title)}"` : ""}>${text}</a>`;
    },
    image({ href, title, text }) {
      if (!/^(https?:|blob:|data:image\/(?:png|jpe?g|gif|webp);base64,)/i.test(href)) return escapeHtml(text);
      return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${title ? ` title="${escapeHtml(title)}"` : ""}>`;
    },
  },
});

export function renderMarkdown(content: string): string {
  return markdown.parse(content, { async: false });
}

export const parseTags = (value: string): string[] => [
  ...new Set(
    value
      .split(/[,，\s]+/)
      .map((tag) => tag.replace(/^#+|#+$/g, ""))
      .filter(Boolean),
  ),
];
