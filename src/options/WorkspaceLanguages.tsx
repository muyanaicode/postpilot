import type { Draft } from "~drafts/types";
import { getLocale, t } from "~postpilot/i18n";
import { CONTENT_LANGUAGES, decideLanguage, languageLabel, normalizeLanguage } from "~postpilot/language-policy";
import type { PlatformInfo } from "~sync/common";

export default function WorkspaceLanguages({
  draft,
  platforms,
  browserLanguage,
  onChange,
}: {
  draft: Draft;
  platforms: PlatformInfo[];
  browserLanguage: string;
  onChange: (patch: Partial<Draft>) => void;
}) {
  const locale = getLocale();
  const choices = [
    ...new Set(
      [...CONTENT_LANGUAGES, browserLanguage, draft.sourceLanguage, ...Object.values(draft.targetLanguages ?? {})]
        .map((value) => normalizeLanguage(value))
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  const options = choices.map((language) => (
    <option key={language} value={language}>
      {languageLabel(language, locale)}
    </option>
  ));
  const text = `${draft.title}\n${draft.content}`;
  return (
    <details className="pp-language-guidance" open={(platforms.length > 0 && platforms.length <= 3) || undefined}>
      <summary>{t("wsLanguageSuggestions", platforms.length)}</summary>
      <p className="pp-muted">{t("wsLanguageRulesOnly")}</p>
      <label className="pp-content-language-field">
        {t("wsSourceLanguage")}
        <select
          data-field="source-language"
          value={draft.sourceLanguage ?? "auto"}
          onChange={(event) =>
            onChange({ sourceLanguage: event.target.value === "auto" ? undefined : event.target.value })
          }>
          <option value="auto">{t("wsLanguageAutoDetect")}</option>
          {options}
        </select>
      </label>
      <p className="pp-muted">{t("wsBrowserLanguageHint", languageLabel(browserLanguage, locale))}</p>
      <ul>
        {platforms.map((platform) => {
          const decision = decideLanguage({
            text,
            sourceLanguage: draft.sourceLanguage,
            targetLanguage: draft.targetLanguages?.[platform.name],
            browserLanguage,
            chineseChannel: platform.tags?.includes("CN") ?? false,
          });
          const output =
            decision.target === "source" ? t("wsLanguageKeepOriginal") : languageLabel(decision.target, locale);
          return (
            <li className="pp-language-row" key={platform.name}>
              <label htmlFor={`language-${platform.name}`}>
                {platform.platformName}
                <small>{t("wsLanguageOutput")}</small>
              </label>
              <select
                id={`language-${platform.name}`}
                data-language-channel={platform.name}
                value={draft.targetLanguages?.[platform.name] ?? "auto"}
                onChange={(event) => {
                  const targetLanguages = { ...draft.targetLanguages };
                  if (event.target.value === "auto") delete targetLanguages[platform.name];
                  else targetLanguages[platform.name] = event.target.value;
                  onChange({ targetLanguages });
                }}>
                <option value="auto">{t("wsLanguageRecommendation", output)}</option>
                <option value="source">{t("wsLanguageKeepOriginal")}</option>
                <option value="browser">{t("wsLanguageUseBrowser")}</option>
                {options}
              </select>
              <p data-language-action={decision.action}>
                {t(
                  {
                    manual: "wsLanguageReasonManual",
                    source: "wsLanguageReasonSource",
                    browser: "wsLanguageReasonBrowser",
                    chineseChannel: "wsLanguageReasonChinese",
                    uncertain: "wsLanguageReasonUncertain",
                  }[decision.reason],
                )}{" "}
                ·{" "}
                {t(
                  { keep: "wsLanguageKeep", translate: "wsLanguageTranslate", review: "wsLanguageReview" }[
                    decision.action
                  ],
                )}
              </p>
            </li>
          );
        })}
      </ul>
      <p className="pp-muted">{t("wsLanguageNoAutoRewrite")}</p>
    </details>
  );
}
