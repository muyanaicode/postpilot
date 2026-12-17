export const REQUIRED_PUBLISH_TARGETS = new Set(["DYNAMIC_REDDIT", "ARTICLE_SUBSTACK", "ARTICLE_ZSXQ"]);

// Only new-post/group destinations are accepted for the platform-specific forms.
export function normalizePublishTarget(platform: string, value: string): string {
  const url = new URL(value.trim());
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid target");
  if (!REQUIRED_PUBLISH_TARGETS.has(platform)) return url.href;
  if (url.protocol !== "https:" || url.port || url.hash) throw new Error("Invalid target");
  if (platform === "DYNAMIC_REDDIT") {
    const match = url.pathname.match(/^\/r\/([a-z0-9_]+)\/submit\/?$/i);
    const types = url.searchParams.getAll("type");
    if (
      !["reddit.com", "www.reddit.com"].includes(url.hostname) ||
      !match ||
      [...url.searchParams.keys()].some((key) => key !== "type") ||
      types.length > 1 ||
      (types.length && !["TEXT", "IMAGE", "VIDEO"].includes(types[0]))
    )
      throw new Error("Invalid target");
    return `https://www.reddit.com/r/${match[1]}/submit${types.length ? `?type=${types[0]}` : ""}`;
  }
  if (url.search) throw new Error("Invalid target");
  if (
    platform === "ARTICLE_SUBSTACK" &&
    /^[a-z0-9-]+\.substack\.com$/.test(url.hostname) &&
    /^\/publish\/post\/?$/.test(url.pathname)
  ) {
    return `${url.origin}/publish/post`;
  }
  if (platform === "ARTICLE_ZSXQ" && url.hostname === "wx.zsxq.com" && /^\/group\/[0-9]+\/?$/.test(url.pathname)) {
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  }
  throw new Error("Invalid target");
}
