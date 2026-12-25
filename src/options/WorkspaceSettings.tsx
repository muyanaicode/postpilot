import { Storage } from "@plasmohq/storage";
import { useEffect, useMemo, useRef, useState } from "react";
import { OtpCodeInput, toast } from "~components/ui";
import { FRESH_KEY, isFreshStart } from "~drafts/useDraft";
import { AI_CONFIG_KEY, type AiConfig } from "~postpilot/ai";
import { downloadBackup, exportBackup, importBackup } from "~postpilot/backup";
import {
  CLOUD_SESSION_STORAGE_KEY,
  type CloudAccountProfile,
  type CloudSessionState,
  clearCloudSession,
  fetchConsoleCloudProfile,
} from "~postpilot/commercial-catalog";
import {
  CONSOLE_BRAND_STORAGE_KEY,
  type ConsoleBrandPreference,
  resolveConsoleBrand,
  resolveConsoleOrigin,
  resolveConsoleSuiteUrl,
} from "~postpilot/gtm";
import { errorMessage, getLocale, t } from "~postpilot/i18n";
import {
  IMAGE_CONFIG_KEY,
  type ImageConfig,
  type PriceSnapshot,
  fetchPricing,
  getImageConfig,
  isImageConfigured,
} from "~postpilot/image";
import {
  type ByokKeyConfig,
  type CliBridgeConfig,
  type ImageSource,
  byokDefaults,
  cliDefaults,
  getByokConfig,
  getCliConfig,
  getPreferredSource,
  isByokReady,
  isCliReady,
  probeCliBridge,
  saveByokConfig,
  saveCliConfig,
  savePreferredSource,
} from "~postpilot/image-source";
import { AUTO_PUBLISH_CAPABILITIES } from "~postpilot/publish-capabilities";

export default function WorkspaceSettings({
  theme,
  onTheme,
  onClearDraft,
}: {
  theme: string;
  onTheme: (theme: string) => void;
  onClearDraft: () => void;
}) {
  const [freshStart, setFreshStart] = useState(isFreshStart);
  const storage = useMemo(() => new Storage({ area: "local" }), []);
  const [config, setConfig] = useState<AiConfig>({ url: "", token: "" });
  const [imageConfig, setImageConfig] = useState<ImageConfig>({ url: "", token: "" });
  const [imagePricing, setImagePricing] = useState<PriceSnapshot | null>(null);
  const [imageSaved, setImageSaved] = useState(false);
  const [imageError, setImageError] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  const [byok, setByok] = useState<ByokKeyConfig>(byokDefaults);
  const [cli, setCli] = useState<CliBridgeConfig>(cliDefaults);
  const [preferredSource, setPreferredSource] = useState<ImageSource>("subscription");
  const [byokSaved, setByokSaved] = useState(false);
  const [cliSaved, setCliSaved] = useState(false);
  const [cliHealth, setCliHealth] = useState<string>("");
  const [cliHealthBusy, setCliHealthBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [backupPassword, setBackupPassword] = useState("");
  const [backupIncludeMedia, setBackupIncludeMedia] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState("");
  const [backupError, setBackupError] = useState("");
  const [consoleBrand, setConsoleBrand] = useState<ConsoleBrandPreference>("auto");
  const [cloudSession, setCloudSession] = useState<CloudSessionState | null>(null);
  const [cloudProfile, setCloudProfile] = useState<CloudAccountProfile | null>(null);
  const [trustedDomains, setTrustedDomains] = useState<Array<{ id: string; domain: string }>>([]);
  const [trustedDomainsBusyId, setTrustedDomainsBusyId] = useState<string | null>(null);
  const [trustedDomainsNotice, setTrustedDomainsNotice] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [pairingNotice, setPairingNotice] = useState("");
  const backupFile = useRef<HTMLInputElement>(null);
  const locale = getLocale();
  const isZh = locale.toLowerCase().startsWith("zh");
  const activeBrand = resolveConsoleBrand(consoleBrand, locale);
  const activeOrigin = resolveConsoleOrigin(activeBrand);
  const supportHelpHref = resolveConsoleSuiteUrl({ preferredBrand: consoleBrand, lang: locale, surface: "help" });
  const buyUpgradeHref = resolveConsoleSuiteUrl({ preferredBrand: consoleBrand, lang: locale, surface: "buy" });
  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) return;
    let active = true;
    void chrome.storage.local
      .get([CONSOLE_BRAND_STORAGE_KEY, CLOUD_SESSION_STORAGE_KEY])
      .then(async (bag) => {
        if (!active) return;
        const savedBrand = bag?.[CONSOLE_BRAND_STORAGE_KEY];
        if (savedBrand === "auto" || savedBrand === "paibaowork" || savedBrand === "pulseagent") {
          setConsoleBrand(savedBrand);
        }
        const session = bag?.[CLOUD_SESSION_STORAGE_KEY] as CloudSessionState | undefined;
        if (session?.accessToken) {
          setCloudSession(session);
          const profile = await fetchConsoleCloudProfile(session.origin, session.accessToken, isZh ? "zh" : "en");
          if (active) setCloudProfile(profile);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isZh]);
  useEffect(() => {
    storage
      .get<AiConfig>(AI_CONFIG_KEY)
      .then((value) => {
        setConfig(value ?? { url: "", token: "" });
        setReady(true);
      })
      .catch((cause) => {
        console.error("PostPilot connection settings read failed", cause instanceof Error ? cause.name : "Error");
        setError(cause);
      });
  }, [storage]);
  useEffect(() => {
    getImageConfig()
      .then((value) => setImageConfig(value))
      .catch((cause) =>
        console.error("PostPilot image settings read failed", cause instanceof Error ? cause.name : "Error"),
      );
    getByokConfig()
      .then(setByok)
      .catch(() => undefined);
    getCliConfig()
      .then(setCli)
      .catch(() => undefined);
    getPreferredSource()
      .then(setPreferredSource)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
    let active = true;
    chrome.runtime.sendMessage({ action: "MULTIPOST_EXTENSION_GET_TRUSTED_DOMAINS" }, (resp) => {
      if (!active || chrome.runtime.lastError) return;
      const list = Array.isArray(resp?.trustedDomains)
        ? (resp.trustedDomains as Array<{ id: string; domain: string }>)
        : [];
      setTrustedDomains(list);
    });
    return () => {
      active = false;
    };
  }, []);
  const revokeTrustedDomain = async (item: { id: string; domain: string }) => {
    if (
      !window.confirm(
        isZh
          ? `确认撤销「${item.domain}」的授权？撤销后该网站将无法直接向扩展发送草稿。`
          : `Revoke trust for "${item.domain}"? That website will no longer be able to send drafts directly to PostPilot.`,
      )
    ) {
      return;
    }
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
    setTrustedDomainsBusyId(item.id);
    setTrustedDomainsNotice("");
    chrome.runtime.sendMessage(
      { action: "MULTIPOST_EXTENSION_DELETE_TRUSTED_DOMAIN", data: { domainId: item.id } },
      (resp) => {
        setTrustedDomainsBusyId(null);
        if (chrome.runtime.lastError || !resp?.success) {
          setTrustedDomainsNotice(
            isZh ? "撤销授权失败，请刷新后重试。" : "Failed to revoke trusted domain. Please retry.",
          );
          return;
        }
        const nextList = Array.isArray(resp.trustedDomains)
          ? (resp.trustedDomains as Array<{ id: string; domain: string }>)
          : trustedDomains.filter((d) => d.id !== item.id);
        setTrustedDomains(nextList);
        setTrustedDomainsNotice(isZh ? `已撤销「${item.domain}」的访问授权。` : `Revoked access for "${item.domain}".`);
      },
    );
  };
  const patchByok = (value: Partial<ByokKeyConfig>) => {
    setByok((previous) => ({ ...previous, ...value }));
    setByokSaved(false);
  };
  const saveByok = async () => {
    await saveByokConfig(byok);
    setByokSaved(true);
  };
  const patchCli = (value: Partial<CliBridgeConfig>) => {
    setCli((previous) => ({ ...previous, ...value }));
    setCliSaved(false);
    setCliHealth("");
  };
  const saveCli = async () => {
    await saveCliConfig(cli);
    setCliSaved(true);
  };
  const checkCliHealth = async () => {
    setCliHealthBusy(true);
    setCliHealth("");
    try {
      const health = await probeCliBridge(cli);
      const ok = (health?.tools || []).filter((x: any) => x.supportsImage && x.available).map((x: any) => x.id);
      setCliHealth(ok.length ? `${t("wsCliHealthOk")}: ${ok.join(", ")}` : t("wsCliHealthNoImageTool"));
    } catch (_cause) {
      setCliHealth(t("wsCliHealthFail"));
    } finally {
      setCliHealthBusy(false);
    }
  };
  const changePreferred = async (value: ImageSource) => {
    setPreferredSource(value);
    await savePreferredSource(value);
  };
  const patchImage = (value: Partial<ImageConfig>) => {
    setImageConfig((previous) => ({ ...previous, ...value }));
    setImageSaved(false);
  };
  const saveImage = async () => {
    try {
      await storage.set(IMAGE_CONFIG_KEY, imageConfig);
      setImageSaved(true);
      setImageError("");
    } catch (cause) {
      console.error("PostPilot image settings save failed", cause instanceof Error ? cause.name : "Error");
      setImageError(errorMessage(cause));
    }
  };
  const refreshImagePricing = async () => {
    setImageBusy(true);
    setImageError("");
    try {
      const snapshot = await fetchPricing(imageConfig);
      setImagePricing(snapshot);
      await storage.set(IMAGE_CONFIG_KEY, { ...imageConfig, priceCache: { snapshot, fetchedAt: Date.now() } });
    } catch (_cause) {
      setImageError(t("wsImagePricingFailed"));
    } finally {
      setImageBusy(false);
    }
  };
  const patch = (value: Partial<AiConfig>) => {
    setConfig((previous) => ({ ...previous, ...value }));
    setSaved(false);
  };
  const save = async () => {
    try {
      await storage.set(AI_CONFIG_KEY, config);
      setSaved(true);
      setError(null);
    } catch (cause) {
      console.error("PostPilot connection settings save failed", cause instanceof Error ? cause.name : "Error");
      setError(cause);
    }
  };
  const backupErrorText = (cause: unknown) => {
    const code = cause instanceof Error ? cause.message : "";
    const messages: Record<string, string> = {
      BACKUP_PASSWORD_TOO_SHORT: "wsBackupPasswordShort",
      BACKUP_PASSWORD_REQUIRED: "wsBackupPasswordRequired",
      BACKUP_DECRYPT_FAILED: "wsBackupDecryptFailed",
      BACKUP_INVALID: "wsBackupInvalid",
      BACKUP_TOO_LARGE: "wsBackupTooLarge",
      BACKUP_IMPORT_FAILED: "wsBackupImportFailed",
    };
    return t(messages[code] ?? "wsBackupImportFailed");
  };
  const runExport = async () => {
    setBackupBusy(true);
    setBackupNotice(t(backupIncludeMedia ? "wsBackupExportingMedia" : "wsBackupExporting"));
    setBackupError("");
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const { blob, counts } = await exportBackup(backupPassword, { includeMedia: backupIncludeMedia });
      downloadBackup(blob);
      setBackupNotice(
        t("wsBackupExportDone", `${counts.drafts}/${counts.versions}/${counts.publications}/${counts.media}`),
      );
      setBackupPassword("");
    } catch (cause) {
      setBackupError(backupErrorText(cause));
    } finally {
      setBackupBusy(false);
    }
  };
  const runImport = async (file: File | undefined) => {
    if (!file) return;
    setBackupBusy(true);
    setBackupNotice("");
    setBackupError("");
    try {
      const result = await importBackup(file, backupPassword);
      setBackupNotice(
        t(
          "wsBackupImportDone",
          `${result.drafts}/${result.versions}/${result.publications}/${result.media}；${result.skipped.drafts}/${result.skipped.versions}/${result.skipped.publications}/${result.skipped.media}`,
        ),
      );
      setBackupPassword("");
    } catch (cause) {
      setBackupError(backupErrorText(cause));
    } finally {
      setBackupBusy(false);
      if (backupFile.current) backupFile.current.value = "";
    }
  };
  return (
    <section className="pp-settings">
      <h1>{t("wsSettings")}</h1>
      <p className="pp-muted">{t("wsSettingsHelp")}</p>
      <div className="pp-panel pp-settings-panel" data-panel="unified-cloud-account">
        <h2>{isZh ? "云端托管账号与统一 AI 额度" : "Cloud Managed Account & Unified AI Quota"}</h2>
        <p className="pp-muted">
          {cloudSession
            ? isZh
              ? `当前已连接 ${cloudProfile?.tenantName || cloudSession.tenantName || cloudSession.origin}，云端大模型改写与封面配图共享同一账户额度。`
              : `Connected to ${cloudProfile?.tenantName || cloudSession.tenantName || cloudSession.origin}. Hosted AI rewriting and cover generation share one balance.`
            : isZh
              ? "未登录云端工作台时，可免费使用本地智能体运行时与开发者自带密钥（BYOK）；如需开箱即用云端 AI 与跨设备同步，请在「智能体中心」一键免密连接。"
              : "Use the local Agent runtime and BYOK free forever, or sign in via Agent Hub for one-click hosted AI rewriting, covers, and cross-device sync."}
        </p>
        <div className="pp-backup-actions" style={{ flexWrap: "wrap", gap: 8 }}>
          {cloudSession ? (
            <>
              <span className="pp-pill-badge pp-pill-ok">
                {isZh
                  ? `剩余 AI 额度：$${(cloudProfile?.quota?.remainingUsd ?? 0).toFixed(2)}`
                  : `AI Balance: $${(cloudProfile?.quota?.remainingUsd ?? 0).toFixed(2)}`}
              </span>
              <a
                className="pp-primary"
                href={cloudProfile?.upgradeUrl || buyUpgradeHref}
                target="_blank"
                rel="noopener noreferrer">
                {isZh ? "充值算力 / 升级套餐 ↗" : "Top Up / Upgrade ↗"}
              </a>
              <button
                type="button"
                data-variant="secondary"
                onClick={() => {
                  void clearCloudSession().then(() => {
                    setCloudSession(null);
                    setCloudProfile(null);
                  });
                }}>
                {isZh ? "退出云端账号" : "Sign Out"}
              </button>
            </>
          ) : (
            <div style={{ display: "grid", gap: 14, width: "100%" }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <a
                  className="pp-link-button"
                  data-variant="secondary"
                  href={buyUpgradeHref}
                  target="_blank"
                  rel="noopener noreferrer">
                  {isZh
                    ? `查看 ${activeBrand === "pulseagent" ? "PulseAgent" : "PaibaoWork"} 云端方案 ↗`
                    : "View Cloud Managed Plans ↗"}
                </a>
              </div>
              <div
                style={{
                  borderTop: "1px solid var(--line)",
                  paddingTop: 12,
                  display: "grid",
                  gap: 10,
                }}
                data-panel="cloud-pairing-otp">
                <OtpCodeInput
                  id="pp-cloud-pairing-code"
                  maxLength={8}
                  splitAt={4}
                  value={pairingCode}
                  onChange={(next) => {
                    setPairingCode(next);
                    if (pairingNotice) setPairingNotice("");
                  }}
                  onComplete={(code) => {
                    const msg = isZh
                      ? `已填入配对码 ${code.slice(0, 4)}-${code.slice(4)}，点击下方按钮前往云端确认。`
                      : `Pairing code ${code.slice(0, 4)}-${code.slice(4)} ready. Continue in your cloud workspace.`;
                    setPairingNotice(msg);
                    toast.success(msg);
                  }}
                  label={isZh ? "输入 8 位配对码连接云端工作台" : "Enter 8-character Cloud Workspace Pairing Code"}
                  helperText={
                    isZh
                      ? "支持字母与数字，可直接粘贴（自动去掉横杠与空格）。"
                      : "Letters and digits supported; paste directly (hyphens and spaces are stripped automatically)."
                  }
                />
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <button
                    type="button"
                    className="pp-primary"
                    data-action="open-cloud-pairing"
                    disabled={pairingCode.length !== 8}
                    onClick={() => {
                      const code = pairingCode.toUpperCase();
                      const formatted = `${code.slice(0, 4)}-${code.slice(4)}`;
                      const targetUrl = `${activeOrigin}/device?user_code=${encodeURIComponent(formatted)}`;
                      window.open(targetUrl, "_blank", "noopener,noreferrer");
                      setPairingNotice(
                        isZh
                          ? `已打开云端确认页面，请核对配对码 ${formatted}。`
                          : `Opened cloud confirmation page for code ${formatted}.`,
                      );
                    }}>
                    {isZh ? "前往云端确认配对 ↗" : "Confirm Pairing in Cloud ↗"}
                  </button>
                  {pairingCode.length > 0 && (
                    <button
                      type="button"
                      data-variant="secondary"
                      onClick={() => {
                        setPairingCode("");
                        setPairingNotice("");
                      }}>
                      {isZh ? "清空" : "Clear"}
                    </button>
                  )}
                </div>
                {pairingNotice && (
                  <output className="pp-check-ok" data-pairing-notice>
                    {pairingNotice}
                  </output>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="pp-panel pp-settings-panel">
        <h2>{t("wsLocalDataHeading")}</h2>
        <label className="pp-check-label">
          <input
            type="checkbox"
            data-field="fresh-start"
            aria-label={t("wsFreshStart")}
            checked={freshStart}
            onChange={(event) => {
              setFreshStart(event.target.checked);
              localStorage.setItem(FRESH_KEY, String(event.target.checked));
            }}
          />
          {t("wsFreshStart")}
        </label>
        <p className="pp-muted">{t("wsFreshStartHelp")}</p>
        <p className="pp-muted">{t("wsClearDraftHelp")}</p>
        <button
          type="button"
          data-variant="secondary"
          className="pp-danger"
          data-action="clear-draft"
          onClick={onClearDraft}>
          {t("wsClearDraft")}
        </button>
      </div>
      <div className="pp-panel pp-settings-panel" data-panel="trusted-domains">
        <h2>{isZh ? "已信任的网页域名" : "Trusted Web Domains"}</h2>
        <p className="pp-muted">
          {isZh
            ? "曾授权可直接向 PostPilot 发送内容的外部网站会列在这里，可随时一键撤销访问权限。"
            : "External web apps you previously authorized to send content to PostPilot appear here. Revoke access at any time."}
        </p>
        {trustedDomains.length === 0 ? (
          <p className="pp-muted" data-trusted-domains-empty>
            {isZh ? "当前没有已授权的第三方网页域名。" : "No trusted third-party web domains authorized yet."}
          </p>
        ) : (
          <ul className="pp-auto-matrix" data-trusted-domains-list>
            {trustedDomains.map((item) => (
              <li key={item.id} data-trusted-domain-id={item.id}>
                <strong>{item.domain}</strong>
                <button
                  type="button"
                  data-variant="secondary"
                  data-action="revoke-trusted-domain"
                  data-domain-id={item.id}
                  disabled={trustedDomainsBusyId === item.id}
                  onClick={() => void revokeTrustedDomain(item)}>
                  {trustedDomainsBusyId === item.id ? (isZh ? "撤销中…" : "Revoking…") : isZh ? "撤销授权" : "Revoke"}
                </button>
              </li>
            ))}
          </ul>
        )}
        {trustedDomainsNotice && (
          <output className="pp-check-ok" data-trusted-domains-notice>
            {trustedDomainsNotice}
          </output>
        )}
      </div>
      <div className="pp-panel pp-settings-panel">
        <details>
          <summary>{t("wsAutoPublishMatrixHeading")}</summary>
          <p className="pp-muted">{t("wsAutoPublishMatrixHelp")}</p>
          <ul className="pp-auto-matrix">
            {Object.entries(AUTO_PUBLISH_CAPABILITIES).map(([platform, capability]) => {
              const verified = capability.status === "verified";
              const fillVerified = !verified && capability.fillStatus === "verified";
              const loginRequired = !verified && !fillVerified && capability.loginRequired === true;
              const label = verified
                ? "wsAutoPublishVerifiedLabel"
                : fillVerified
                  ? "wsAutoPublishFillVerifiedLabel"
                  : loginRequired
                    ? "wsAutoPublishLoginRequiredLabel"
                    : "wsAutoPublishFillOnlyLabel";
              const detail = capability.verifiedAt
                ? t("wsAutoPublishVerifiedAt", capability.verifiedAt)
                : capability.fillVerifiedAt
                  ? t("wsAutoPublishFillVerifiedAt", capability.fillVerifiedAt)
                  : loginRequired
                    ? t("wsAutoPublishLoginRequiredNote")
                    : t("wsAutoPublishNoEvidence");
              return (
                <li
                  key={platform}
                  data-auto-publish-platform={platform}
                  data-auto-publish-status={capability.status}
                  data-auto-publish-fill={capability.fillStatus ?? "none"}
                  data-auto-publish-login={capability.loginRequired ? "required" : "ok"}>
                  <strong>{capability.label}</strong>
                  <span
                    className={`pp-pill-badge ${
                      verified || fillVerified ? "pp-pill-ok" : loginRequired ? "pp-pill-error" : "pp-pill-warn"
                    }`}>
                    {t(label)}
                  </span>
                  <small>{detail}</small>
                </li>
              );
            })}
          </ul>
        </details>
      </div>
      <div className="pp-panel pp-settings-panel">
        <h2>{t("wsBackupHeading")}</h2>
        <p className="pp-muted">{t("wsBackupHelp")}</p>
        <label className="pp-field">
          {t("wsBackupPassword")}
          <input
            data-field="backup-password"
            type="password"
            autoComplete="new-password"
            value={backupPassword}
            onChange={(event) => setBackupPassword(event.target.value)}
          />
        </label>
        <label className="pp-check-label">
          <input
            data-field="backup-include-media"
            type="checkbox"
            aria-label={t("wsBackupIncludeMedia")}
            checked={backupIncludeMedia}
            onChange={(event) => setBackupIncludeMedia(event.target.checked)}
          />
          {t("wsBackupIncludeMedia")}
        </label>
        <p className="pp-muted">{t("wsBackupMediaHint")}</p>
        <div className="pp-backup-actions">
          <button
            type="button"
            data-variant="secondary"
            data-action="backup-export"
            disabled={backupBusy}
            onClick={() => void runExport()}>
            {t("wsBackupExport")}
          </button>
          <button
            type="button"
            data-variant="secondary"
            data-action="backup-import"
            disabled={backupBusy}
            onClick={() => backupFile.current?.click()}>
            {t("wsBackupImport")}
          </button>
          <input
            ref={backupFile}
            data-field="backup-file"
            aria-label={t("wsBackupImport")}
            className="sr-only"
            type="file"
            accept=".postpilot,application/json"
            onChange={(event) => void runImport(event.target.files?.[0])}
          />
        </div>
        {backupNotice && (
          <output className="pp-check-ok" data-backup-status="ok">
            {backupNotice}
          </output>
        )}
        {backupError && (
          <p className="pp-check-error" role="alert" data-backup-status="error">
            {backupError}
          </p>
        )}
      </div>
      <div className="pp-panel pp-settings-panel">
        <h2>{t("ppTheme")}</h2>
        <select aria-label={t("ppTheme")} value={theme} onChange={(event) => onTheme(event.target.value)}>
          <option value="system">{t("ppThemeSystem")}</option>
          <option value="light">{t("ppThemeLight")}</option>
          <option value="dark">{t("ppThemeDark")}</option>
        </select>
      </div>
      <details className="pp-panel pp-settings-panel" data-panel="developer-byok">
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>
          {isZh
            ? "开发者高级配置：自带模型密钥（BYOK · 免费）与自定义接口"
            : "Developer Advanced: Bring Your Own API Keys (BYOK · Free) & Custom Endpoints"}
        </summary>
        <p className="pp-muted" style={{ marginTop: 8 }}>
          {isZh
            ? "普通用户无需配置此项，连接云端工作台即可直接畅用 AI；极客用户可在此配置自有 OpenAI / DeepSeek / Gemini / 本地模型接口，完全零云端成本。"
            : "Skip this section if you use Cloud Managed sign-in. Developers can configure self-hosted or BYOK model endpoints here at $0 platform cost."}
        </p>
        <div style={{ display: "grid", gap: 16, marginTop: 12 }}>
          <div>
            <h2>{t("wsAISettingsTitle")}</h2>
            <p className="pp-muted">{t("wsAIHelp")}</p>
            {Boolean(error) && <p role="alert">{errorMessage(error)}</p>}
            <fieldset disabled={!ready} className="pp-settings-fields">
              <label className="pp-field">
                {t("ppAiSource")}
                <select
                  value={config.mode ?? "cloud"}
                  onChange={(event) => patch({ mode: event.target.value as AiConfig["mode"] })}>
                  <option value="cloud">{t("wsGateway")}</option>
                  <option value="byok">{t("wsByok")}</option>
                </select>
              </label>
              {(config.mode ?? "cloud") === "cloud" ? (
                <>
                  <label className="pp-field">
                    {t("ppCloudUrl")}
                    <input
                      type="url"
                      placeholder={`${activeOrigin}/api/postpilot`}
                      value={config.url}
                      onChange={(event) => patch({ url: event.target.value })}
                    />
                  </label>
                  <label className="pp-field">
                    {t("ppCloudToken")}
                    <input
                      type="text"
                      className="pp-secret-input"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={config.token}
                      onChange={(event) => patch({ token: event.target.value })}
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="pp-field">
                    {t("ppByokBase")}
                    <input
                      type="url"
                      value={config.byokBase ?? ""}
                      onChange={(event) => patch({ byokBase: event.target.value })}
                    />
                  </label>
                  <label className="pp-field">
                    {t("ppByokKey")}
                    <input
                      type="text"
                      className="pp-secret-input"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={config.byokKey ?? ""}
                      onChange={(event) => patch({ byokKey: event.target.value })}
                    />
                  </label>
                  <label className="pp-field">
                    {t("ppByokModel")}
                    <input
                      value={config.byokModel ?? ""}
                      onChange={(event) => patch({ byokModel: event.target.value })}
                    />
                  </label>
                </>
              )}
              <button type="button" onClick={() => void save()}>
                {t("wsSaveSettings")}
              </button>
              {saved && <output>{t("wsAIConfigSaved")}</output>}
            </fieldset>
          </div>
          <div>
            <h2>{t("wsImageSettingsTitle")}</h2>
            <p className="pp-muted">{t("wsImageHelp")}</p>
            {imageError && (
              <p className="pp-check-error" role="alert" data-image-settings-error>
                {imageError}
              </p>
            )}
            <p className="pp-muted" data-image-configured={isImageConfigured(imageConfig) ? "yes" : "no"}>
              {t(isImageConfigured(imageConfig) ? "wsImageStatusConfigured" : "wsImageNotConfigured")}
            </p>
            <fieldset className="pp-settings-fields">
              <label className="pp-field">
                {t("wsImageGatewayUrl")}
                <input
                  data-field="image-url"
                  type="url"
                  placeholder={`${activeOrigin}/api/postpilot`}
                  value={imageConfig.url}
                  onChange={(event) => patchImage({ url: event.target.value })}
                />
              </label>
              <label className="pp-field">
                {t("wsImageLicenseToken")}
                <input
                  data-field="image-token"
                  type="text"
                  className="pp-secret-input"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={imageConfig.token}
                  onChange={(event) => patchImage({ token: event.target.value })}
                />
              </label>
              <label className="pp-check-label">
                <input
                  type="checkbox"
                  data-field="image-gif-mask"
                  aria-label={t("wsImageGifMask")}
                  checked={Boolean(imageConfig.trace?.gifMask)}
                  onChange={(event) =>
                    patchImage({ trace: { ...(imageConfig.trace ?? {}), gifMask: event.target.checked } })
                  }
                />
                {t("wsImageGifMask")}
              </label>
              <p className="pp-muted">{t("wsImageTokenOnlyHelp")}</p>
              <div className="pp-backup-actions">
                <button type="button" data-action="image-save" onClick={() => void saveImage()}>
                  {t("wsSaveSettings")}
                </button>
                <button
                  type="button"
                  data-action="image-refresh-pricing"
                  disabled={imageBusy || !imageConfig.url}
                  onClick={() => void refreshImagePricing()}>
                  {imageBusy ? t("wsImageRefreshing") : t("wsImageRefreshPricing")}
                </button>
              </div>
              {imageSaved && <output>{t("wsAIConfigSaved")}</output>}
              {imagePricing && (
                <div className="pp-image-price-list" data-image-pricing>
                  <p className="pp-muted">{t("wsImagePriceSource", imagePricing.updatedAt || "")}</p>
                  <ul>
                    {Object.entries(imagePricing.tiers).map(([id, value]) => (
                      <li key={id}>
                        <strong>{value.name ?? id}</strong> ¥{Number(value.retail_cny).toFixed(2)}/
                        {t("wsImagePerImage")} · {value.credits} {t("wsImageCredits")}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </fieldset>
          </div>
          <div>
            <h2>{t("wsImageSourceTitle")}</h2>
            <p className="pp-muted">{t("wsImageSourceHelp")}</p>
            <label className="pp-field">
              {t("wsImageSourceDefault")}
              <select
                data-field="image-source"
                value={preferredSource}
                onChange={(event) => void changePreferred(event.target.value as ImageSource)}>
                <option value="subscription">{t("wsImageSourceSubscription")}</option>
                <option value="byok">{t("wsImageSourceByok")}</option>
                <option value="cli">{t("wsImageSourceCli")}</option>
              </select>
            </label>
          </div>
          <div>
            <h2>{t("wsByokTitle")}</h2>
            <p className="pp-muted">{t("wsByokHelp")}</p>
            <p className="pp-muted" data-byok-status>
              {isByokReady(byok) ? t("wsByokReady") : t("wsByokNotConfigured")}
            </p>
            <fieldset className="pp-settings-fields">
              <label className="pp-field">
                {t("wsByokProvider")}
                <select
                  data-field="byok-provider"
                  value={byok.provider}
                  onChange={(event) => patchByok({ provider: event.target.value as ByokKeyConfig["provider"] })}>
                  <option value="openai">OpenAI</option>
                  <option value="xai">xAI (Grok)</option>
                  <option value="google">Google (Gemini)</option>
                </select>
              </label>
              <label className="pp-field">
                {t("wsByokBaseUrl")}
                <input
                  data-field="byok-baseurl"
                  type="url"
                  value={byok.baseUrl}
                  onChange={(event) => patchByok({ baseUrl: event.target.value })}
                />
              </label>
              <label className="pp-field">
                {t("wsByokModel")}
                <input
                  data-field="byok-model"
                  value={byok.model}
                  onChange={(event) => patchByok({ model: event.target.value })}
                />
              </label>
              <label className="pp-field">
                {t("wsByokKey")}
                <input
                  data-field="byok-key"
                  type="text"
                  className="pp-secret-input"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={byok.apiKey}
                  onChange={(event) => patchByok({ apiKey: event.target.value })}
                />
              </label>
              <p className="pp-muted">{t("wsByokSecurity")}</p>
              <button type="button" data-action="byok-save" onClick={() => void saveByok()}>
                {t("wsSaveSettings")}
              </button>
              {byokSaved && <output>{t("wsAIConfigSaved")}</output>}
            </fieldset>
          </div>
          <div>
            <h2>{t("wsCliTitle")}</h2>
            <p className="pp-muted">{t("wsCliHelp")}</p>
            <p className="pp-muted" data-cli-status>
              {isCliReady(cli) ? t("wsCliReady") : t("wsCliNotConfigured")}
            </p>
            <fieldset className="pp-settings-fields">
              <label className="pp-field">
                {t("wsCliBridgeUrl")}
                <input
                  data-field="cli-bridgeurl"
                  type="url"
                  value={cli.bridgeUrl}
                  onChange={(event) => patchCli({ bridgeUrl: event.target.value })}
                />
              </label>
              <label className="pp-field">
                {t("wsCliToken")}
                <input
                  data-field="cli-token"
                  type="text"
                  className="pp-secret-input"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={cli.token}
                  onChange={(event) => patchCli({ token: event.target.value })}
                />
              </label>
              <label className="pp-field">
                {t("wsCliTool")}
                <select
                  data-field="cli-tool"
                  value={cli.tool}
                  onChange={(event) => patchCli({ tool: event.target.value })}>
                  <option value="auto">auto</option>
                  <option value="imagemagick">imagemagick</option>
                  <option value="codex">codex</option>
                  <option value="grok">grok</option>
                  <option value="gemini">gemini</option>
                </select>
              </label>
              <p className="pp-muted">{t("wsCliInstallHint")}</p>
              <div className="pp-backup-actions">
                <button type="button" data-action="cli-save" onClick={() => void saveCli()}>
                  {t("wsSaveSettings")}
                </button>
                <button
                  type="button"
                  data-action="cli-health"
                  disabled={cliHealthBusy}
                  onClick={() => void checkCliHealth()}>
                  {cliHealthBusy ? t("wsCliChecking") : t("wsCliHealth")}
                </button>
              </div>
              {cliSaved && <output>{t("wsAIConfigSaved")}</output>}
              {cliHealth && (
                <p className="pp-muted" data-cli-health>
                  {cliHealth}
                </p>
              )}
            </fieldset>
          </div>
        </div>
      </details>

      <div className="pp-panel pp-settings-panel pp-help">
        <h2>{t("wsHelp")}</h2>
        {(
          [
            ["wsHelpHow", "wsHelpHowAnswer"],
            ["wsHelpSecurity", "wsHelpSecurityAnswer"],
            ["wsHelpSession", "wsHelpSessionAnswer"],
            ["wsHelpMore", "wsHelpMoreAnswer"],
          ] as const
        ).map(([question, answer]) => (
          <details key={question} data-faq={question}>
            <summary>{t(question)}</summary>
            <p>{t(answer)}</p>
          </details>
        ))}
        <a
          className="pp-contact"
          data-action="contact"
          href={supportHelpHref}
          target="_blank"
          rel="noopener noreferrer">
          {t("wsContact")} ↗
        </a>
        <p className="pp-muted" data-about="version">
          PostPilot · {t("wsExtensionVersion", chrome.runtime.getManifest().version)}
        </p>
      </div>
    </section>
  );
}
