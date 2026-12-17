// Platforms whose composer scheduling control is actually filled by an adapter.
// Listing a platform here is not proof that the platform accepted the schedule.
export const NATIVE_SCHEDULE_TARGETS = new Set([
  "VIDEO_BILIBILI",
  "VIDEO_DOUYIN",
  "VIDEO_KUAISHOU",
  "VIDEO_REDNOTE",
  "VIDEO_WEIXINCHANNEL",
  "VIDEO_YOUTUBE",
  "ARTICLE_CSDN",
]);

export const supportsNativeScheduling = (platform: string) => NATIVE_SCHEDULE_TARGETS.has(platform);

export function localDateTime(timestamp?: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
