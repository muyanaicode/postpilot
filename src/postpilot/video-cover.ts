// Capture a real frame from a local video and turn it into a cover file.
// The frame is center-cropped to the requested aspect so portrait covers are
// not squashed.

export async function frameFileFromVideo(
  video: HTMLVideoElement,
  aspect: "16:9" | "9:16",
  name: string,
): Promise<File> {
  if (!video.videoWidth || !video.videoHeight) throw new Error("Video frame is not ready");
  const [width, height] = aspect === "16:9" ? [1280, 720] : [720, 1280];
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable");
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
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  if (!blob) throw new Error("Frame capture failed");
  return new File([blob], name, { type: "image/jpeg" });
}
