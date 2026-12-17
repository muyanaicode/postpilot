interface PreprocessorOptions {
  removeEmptyParagraphs?: boolean;
  removeNonEditableElements?: boolean;
  tagsToRemove?: string[];
}

const defaultOptions: PreprocessorOptions = {
  removeEmptyParagraphs: true,
  removeNonEditableElements: true,
  tagsToRemove: ["style", "script", "svg", "link"],
};

export function preprocessor(content: string, options: PreprocessorOptions = defaultOptions): string {
  try {
    const resolvedOptions = { ...defaultOptions, ...options };
    const parser = new DOMParser();
    const doc = parser.parseFromString(content, "text/html");

    Array.from(doc.getElementsByTagName("img")).forEach((img) => {
      if (!img.getAttribute("referrerpolicy")) {
        img.setAttribute("referrerpolicy", "no-referrer");
      }
      const dataSrc = img.getAttribute("data-src");
      if (dataSrc) {
        img.setAttribute("src", dataSrc);
      }
      const src = img.getAttribute("src");
      if (src?.startsWith("//")) {
        img.setAttribute("src", `https:${src}`);
      }
      img.removeAttribute("alt");
      img.removeAttribute("title");
    });

    Array.from(doc.getElementsByTagName("video")).forEach((video) => {
      const poster = video.getAttribute("poster");
      if (poster && video.parentNode) {
        const img = doc.createElement("img");
        img.setAttribute("src", poster);
        video.parentNode.replaceChild(img, video);
      } else if (video.parentNode) {
        video.parentNode.removeChild(video);
      }
    });

    if (resolvedOptions.tagsToRemove?.length) {
      resolvedOptions.tagsToRemove.forEach((tag) => {
        doc.querySelectorAll(tag).forEach((el) => el.remove());
      });
    }

    if (resolvedOptions.removeNonEditableElements) {
      doc.querySelectorAll('*[contenteditable="false"]').forEach((el) => el.remove());
    }

    if (resolvedOptions.removeEmptyParagraphs) {
      doc.querySelectorAll("p").forEach((p) => {
        if (p.innerHTML.trim() === "") {
          p.remove();
        }
      });
    }

    doc.querySelectorAll("a").forEach((link) => {
      const replacement = doc.createElement("span");
      replacement.innerHTML = link.innerHTML;
      link.replaceWith(replacement);
    });

    return doc.body.innerHTML;
  } catch (error) {
    console.error("PostPilot scraper preprocessing failed", error instanceof Error ? error.name : "Error");
    return content;
  }
}
