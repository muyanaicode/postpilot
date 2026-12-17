import { useSyncExternalStore } from "react";
import en from "../../locales/en/messages.json";
import zh from "../../locales/zh_CN/messages.json";
import { workspaceMessages } from "./workspace-messages";

export type Lang = "auto" | "en" | "zh_CN";
type Entry = { message: string; placeholders?: Record<string, { content: string }> };
const KEY = "postpilot.lang";
const PACKS: Record<"en" | "zh_CN", Record<string, Entry>> = { en, zh_CN: zh };
const listeners = new Set<() => void>();
const nativeMessage = globalThis.chrome?.i18n?.getMessage.bind(chrome.i18n);

export function getLang(): Lang {
  const value = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
  return value === "en" || value === "zh_CN" ? value : "auto";
}

export function getResolvedLang(): "en" | "zh_CN" {
  const language = getLang();
  if (language !== "auto") return language;
  const browserLanguage = globalThis.chrome?.i18n?.getUILanguage() ?? globalThis.navigator?.language ?? "en";
  return /^zh/i.test(browserLanguage) ? "zh_CN" : "en";
}

export const getLocale = () => (getResolvedLang() === "zh_CN" ? "zh-CN" : "en");

function notify() {
  if (typeof document !== "undefined") document.documentElement.lang = getLocale();
  for (const listener of listeners) listener();
}

export function setLang(language: Lang) {
  localStorage.setItem(KEY, language);
  notify();
}

export function useLanguage(): Lang {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => `${getLang()}:${getResolvedLang()}`,
  );
  return getLang();
}

function message(name: string, substitutions?: string | string[]): string {
  const language = getResolvedLang();
  const custom = workspaceMessages[name]?.[language];
  const entry = PACKS[language][name] ?? PACKS.en[name];
  if (!custom && !entry) return nativeMessage?.(name, substitutions) || name;
  const args = substitutions === undefined ? [] : Array.isArray(substitutions) ? substitutions : [substitutions];
  const template = (custom ?? entry.message).replace(
    /\$([a-z_][a-z0-9_]*)\$/gi,
    (whole, key: string) => entry?.placeholders?.[key.toLowerCase()]?.content ?? whole,
  );
  return template.replace(/\$\$|\$(\d+)/g, (whole, index: string) =>
    whole === "$$" ? "$" : (args[Number(index) - 1] ?? ""),
  );
}

if (globalThis.chrome?.i18n) chrome.i18n.getMessage = message;
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === KEY || event.key === null) notify();
  });
  window.addEventListener("languagechange", notify);
  notify();
}

export const t = (name: string, ...subs: (string | number)[]) => message(name, subs.map(String));

export type UiMessage = { key: string; subs: (string | number)[] };
export const textMessage = (key: string, ...subs: (string | number)[]): UiMessage => ({ key, subs });
export const renderMessage = (value: UiMessage | string) =>
  typeof value === "string" ? value : t(value.key, ...value.subs);

const platformKeys = new Map<string, string>();
for (const pack of Object.values(PACKS)) {
  for (const [key, entry] of Object.entries(pack)) if (key.startsWith("platform")) platformKeys.set(entry.message, key);
}
export const translatePlatformName = (value: string) => (platformKeys.has(value) ? t(platformKeys.get(value)!) : value);

export class LocalizedError extends Error {
  constructor(
    public key: string,
    public subs: (string | number)[] = [],
  ) {
    super(key);
    this.name = "LocalizedError";
  }
}
export const uiError = (key: string, ...subs: (string | number)[]) => new LocalizedError(key, subs);
export const errorMessage = (cause: unknown) =>
  cause instanceof LocalizedError
    ? t(cause.key, ...cause.subs)
    : cause instanceof Error
      ? cause.message
      : t("wsOperationFailed");
