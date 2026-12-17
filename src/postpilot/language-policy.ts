export const CONTENT_LANGUAGES = ["zh", "en", "ja", "ko", "fr", "de", "es", "pt", "it", "ru", "ar", "hi"];
const DETECTION = { minimumScriptLetters: 4, minimumHanShare: 0.4, minimumEnglishWords: 6, minimumEnglishHints: 3 };
const ENGLISH_HINTS = new Set(
  "the and this that is are was were to of in with for from you your we our can will should not a an".split(" "),
);

export function normalizeLanguage(value?: string): string | undefined {
  if (!value || ["auto", "source", "browser", "und"].includes(value) || value.length > 40) return undefined;
  try {
    return new Intl.Locale(value).toString();
  } catch {
    return undefined;
  }
}

export function getBrowserLanguage(): string {
  for (const candidate of [...(globalThis.navigator?.languages ?? []), globalThis.navigator?.language]) {
    const language = normalizeLanguage(candidate);
    if (language) return language;
  }
  return "en";
}

export function detectSourceLanguage(content: string): string | undefined {
  const text = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<[^>]+>/g, " ");
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  if (count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) >= DETECTION.minimumScriptLetters) return "ja";
  if (count(/\p{Script=Hangul}/gu) >= DETECTION.minimumScriptLetters) return "ko";
  const han = count(/\p{Script=Han}/gu);
  const letters = count(/\p{L}/gu);
  if (han >= DETECTION.minimumScriptLetters && han / Math.max(letters, 1) >= DETECTION.minimumHanShare) return "zh";
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  if (
    han === 0 &&
    words.length >= DETECTION.minimumEnglishWords &&
    words.filter((word) => ENGLISH_HINTS.has(word)).length >= DETECTION.minimumEnglishHints
  )
    return "en";
  return undefined;
}

export interface LanguageDecision {
  target: string;
  source?: string;
  reason: "manual" | "source" | "browser" | "chineseChannel" | "uncertain";
  action: "keep" | "translate" | "review";
}

export function decideLanguage({
  text,
  sourceLanguage,
  targetLanguage,
  browserLanguage,
  chineseChannel,
}: {
  text: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  browserLanguage: string;
  chineseChannel: boolean;
}): LanguageDecision {
  const source = normalizeLanguage(sourceLanguage) ?? detectSourceLanguage(text);
  const browser = normalizeLanguage(browserLanguage) ?? "en";
  let target: string;
  let reason: LanguageDecision["reason"];
  if (targetLanguage === "source") {
    target = "source";
    reason = "manual";
  } else if (targetLanguage === "browser") {
    target = browser;
    reason = "manual";
  } else if (normalizeLanguage(targetLanguage)) {
    target = normalizeLanguage(targetLanguage)!;
    reason = "manual";
  } else if (!source && text.trim()) {
    target = "source";
    reason = "uncertain";
  } else if (chineseChannel) {
    target = "zh";
    reason = "chineseChannel";
  } else if (source) {
    target = source;
    reason = "source";
  } else {
    target = browser;
    reason = "browser";
  }
  const action =
    target === "source"
      ? source
        ? "keep"
        : "review"
      : !source
        ? "review"
        : source.split("-")[0] !== target.split("-")[0] || (target.includes("-") && target !== source)
          ? "translate"
          : "keep";
  return { target, source, reason, action };
}

export function languageLabel(language: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}
