// Compose a high-contrast cover from a real video frame.
// The frame is center-cropped, slightly enhanced, then a short headline is
// drawn with a thick stroke so it stays readable in a feed.

export type CoverStyle = "impact" | "banner" | "minimal";

const FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Arial Black", sans-serif';

export function shortenCoverTitle(value: string): string {
  const clean = value
    .replace(/[“”"'《》【】]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  if (/[\u3400-\u9fff]/.test(clean)) return [...clean].slice(0, 12).join("");
  return clean.split(" ").slice(0, 6).join(" ");
}

function drawFrame(context: CanvasRenderingContext2D, video: HTMLVideoElement, width: number, height: number) {
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  context.drawImage(
    video,
    (video.videoWidth - sourceWidth) / 2,
    (video.videoHeight - sourceHeight) / 2,
    sourceWidth,
    sourceHeight,
    0,
    0,
    width,
    height,
  );
}

function layoutTitle(context: CanvasRenderingContext2D, text: string, width: number, portrait: boolean) {
  const maxWidth = width * 0.86;
  const maxLines = portrait ? 3 : 2;
  const base = Math.round(width * (portrait ? 0.12 : 0.11));
  const spaced = /\s/.test(text);
  const tokens = spaced ? text.split(/\s+/).filter(Boolean) : [...text];
  for (let size = base; size >= 40; size -= 4) {
    context.font = `900 ${size}px ${FONT}`;
    const lines: string[] = [];
    let line = "";
    for (const token of tokens) {
      const candidate = line ? `${line}${spaced ? " " : ""}${token}` : token;
      if (context.measureText(candidate).width > maxWidth && line) {
        lines.push(line);
        line = token;
        if (lines.length === maxLines) break;
      } else {
        line = candidate;
      }
    }
    if (lines.length < maxLines && line) lines.push(line);
    if (lines.length <= maxLines) {
      if (lines.length > 1) {
        const last = [...lines[lines.length - 1]];
        if (last.length === 1) {
          const previous = [...lines[lines.length - 2]];
          if (previous.length > 1) {
            last.unshift(previous.pop() as string);
            lines[lines.length - 2] = previous.join("");
            lines[lines.length - 1] = last.join("");
          }
        }
      }
      const joined = spaced ? lines.join(" ") : lines.join("");
      if (joined.replace(/\s/g, "").length < text.replace(/\s/g, "").length) {
        const last = [...(lines[lines.length - 1] ?? "")];
        lines[lines.length - 1] = `${last.slice(0, -1).join("")}…`;
      }
      return { lines, size };
    }
  }
  return { lines: [[...text].slice(0, 10).join("")], size: 48 };
}

function drawText(
  context: CanvasRenderingContext2D,
  layout: { lines: string[]; size: number },
  width: number,
  height: number,
  style: CoverStyle,
) {
  const { lines, size } = layout;
  const lineHeight = size * 1.08;
  const padding = width * 0.06;
  const baseY = height - padding - (lines.length - 1) * lineHeight - size * 0.15;

  if (style === "banner") {
    const blockHeight = lines.length * lineHeight + size * 0.55;
    const top = baseY - size - size * 0.1;
    context.save();
    context.translate(width / 2, top + blockHeight / 2);
    context.rotate(-0.025);
    context.fillStyle = "#d7262e";
    context.fillRect(-width / 2 - 20, -blockHeight / 2, width + 40, blockHeight);
    context.restore();
  }

  context.textBaseline = "alphabetic";
  context.textAlign = "left";
  context.lineJoin = "round";
  lines.forEach((line, index) => {
    const y = baseY + index * lineHeight;
    context.font = `900 ${size}px ${FONT}`;
    context.lineWidth = Math.max(6, size * (style === "minimal" ? 0.08 : 0.12));
    context.strokeStyle = "rgba(8, 8, 10, 0.92)";
    context.shadowColor = "rgba(0, 0, 0, 0.55)";
    context.shadowBlur = size * 0.18;
    context.shadowOffsetY = size * 0.04;
    context.strokeText(line, padding, y);
    context.shadowColor = "transparent";
    context.shadowBlur = 0;
    context.shadowOffsetY = 0;
    context.fillStyle = style === "impact" ? "#ffe14d" : "#ffffff";
    context.fillText(line, padding, y);
  });

  if (style === "impact") {
    context.fillStyle = "#e23b32";
    context.fillRect(padding + 4, baseY + size * 0.2, Math.min(width * 0.22, 180), Math.max(8, size * 0.07));
  }
}

export async function coverFileFromVideo(
  video: HTMLVideoElement,
  aspect: "16:9" | "9:16",
  title: string,
  style: CoverStyle,
): Promise<File> {
  if (!video.videoWidth || !video.videoHeight) throw new Error("Video frame is not ready");
  const portrait = aspect === "9:16";
  const [width, height] = portrait ? [720, 1280] : [1280, 720];
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable");

  context.filter = "contrast(1.06) saturate(1.12)";
  drawFrame(context, video, width, height);
  context.filter = "none";

  const scrim = context.createLinearGradient(0, height * 0.35, 0, height);
  scrim.addColorStop(0, "rgba(0, 0, 0, 0)");
  scrim.addColorStop(1, "rgba(0, 0, 0, 0.74)");
  context.fillStyle = scrim;
  context.fillRect(0, height * 0.35, width, height * 0.65);

  const vignette = context.createRadialGradient(
    width / 2,
    height / 2,
    height * 0.3,
    width / 2,
    height / 2,
    height * 0.9,
  );
  vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
  vignette.addColorStop(1, "rgba(0, 0, 0, 0.26)");
  context.fillStyle = vignette;
  context.fillRect(0, 0, width, height);

  const headline = shortenCoverTitle(title) || "封面标题";
  drawText(context, layoutTitle(context, headline, width, portrait), width, height, style);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) throw new Error("Cover generation failed");
  return new File([blob], `cover-generated-${style}-${portrait ? "portrait" : "landscape"}.jpg`, {
    type: "image/jpeg",
  });
}
