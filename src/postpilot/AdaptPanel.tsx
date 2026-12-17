import { Accordion, AccordionItem, Button, Chip, Input, Tab, Tabs, Textarea } from "@heroui/react";
import { Storage } from "@plasmohq/storage";
import { useStorage } from "@plasmohq/storage/hook";
import { SparklesIcon, WandIcon } from "lucide-react";
import type React from "react";
import { useMemo, useState } from "react";
import { getRawPlatformInfo } from "~sync/common";
import { type Master, type Variant, lint } from "./adapt";
import { AI_CONFIG_KEY, type AiConfig, aiAdapt, ruleAdaptAll } from "./ai";
import { t } from "./i18n";
import { getProfile } from "./profiles";

export type Variants = Record<string, Variant>;

interface Props {
  kind: "dynamic" | "article" | "video";
  master: Master;
  platforms: string[];
  imageCount?: number;
  value: Variants;
  onChange: (v: Variants) => void;
}

// 发布前调用：返回带 error 的平台名，非空则阻止发布
export function blockingPlatforms(value: Variants, platforms: string[], imageCount = 0) {
  return platforms.filter(
    (p) => value[p] && lint(value[p], getProfile(p), imageCount).some((i) => i.level === "error"),
  );
}

const storage = new Storage({ area: "local" });
const splitTags = (s: string) => s.split(/[,，\s]+/).filter(Boolean);

const AdaptPanel: React.FC<Props> = ({ kind, master, platforms, imageCount = 0, value, onChange }) => {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [cfg, setCfg] = useStorage<AiConfig>({ key: AI_CONFIG_KEY, instance: storage }, { url: "", token: "" });
  const disabled = platforms.length === 0 || !(master.title || master.content);

  const runAi = async () => {
    setBusy(true);
    setNote("");
    try {
      onChange(await aiAdapt(master, kind, platforms));
    } catch (e) {
      onChange(ruleAdaptAll(master, platforms));
      setNote(t("ppAiFallback", (e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const patch = (p: string, v: Partial<Variant>) => onChange({ ...value, [p]: { ...value[p], ...v } });
  const items = useMemo(() => platforms.filter((p) => value[p]), [platforms, value]);

  return (
    <div className="flex flex-col gap-2 p-3 rounded-lg border border-primary-200 bg-primary-50/40">
      <div className="flex gap-2 items-center">
        <Button
          size="sm"
          color="primary"
          isLoading={busy}
          isDisabled={disabled}
          startContent={<SparklesIcon className="size-4" />}
          onPress={runAi}>
          {t("ppAiAdapt")}
        </Button>
        <Button
          size="sm"
          variant="flat"
          isDisabled={disabled}
          startContent={<WandIcon className="size-4" />}
          onPress={() => onChange(ruleAdaptAll(master, platforms))}>
          {t("ppRuleAdapt")}
        </Button>
        {items.length > 0 && (
          <Button size="sm" variant="light" onPress={() => onChange({})}>
            {t("ppClear")}
          </Button>
        )}
      </div>
      {note && <p className="text-xs text-warning-600">{note}</p>}

      {items.length > 0 && (
        <Accordion selectionMode="multiple" isCompact variant="splitted">
          {items.map((p) => {
            const v = value[p];
            const prof = getProfile(p);
            const issues = lint(v, prof, imageCount);
            return (
              <AccordionItem
                key={p}
                title={getRawPlatformInfo(p)?.platformName ?? p}
                subtitle={
                  issues.length ? (
                    <span className={issues.some((i) => i.level === "error") ? "text-danger" : "text-warning-600"}>
                      {issues.map((i) => t(i.key, ...(i.subs ?? []))).join(" · ")}
                    </span>
                  ) : (
                    <span className="text-success">{t("ppReady")}</span>
                  )
                }>
                <div className="flex flex-col gap-2">
                  <Input
                    size="sm"
                    label={prof.titleMax ? t("ppTitleMax", prof.titleMax) : t("ppTitle")}
                    value={v.title ?? ""}
                    onValueChange={(t) => patch(p, { title: t })}
                  />
                  <Textarea
                    size="sm"
                    minRows={3}
                    label={prof.bodyMax ? t("ppBodyMax", prof.bodyMax) : t("ppBody")}
                    value={v.content ?? ""}
                    onValueChange={(c) => patch(p, { content: c })}
                  />
                  <Input
                    size="sm"
                    label={t("ppTags", prof.tagMax)}
                    value={(v.tags ?? []).join(", ")}
                    onValueChange={(t) => patch(p, { tags: splitTags(t) })}
                  />
                  {prof.tdk && (
                    <>
                      <Textarea
                        size="sm"
                        minRows={2}
                        label={t("ppDesc")}
                        value={v.description ?? ""}
                        onValueChange={(d) => patch(p, { description: d })}
                      />
                      {v.keywords?.length ? (
                        <div className="flex flex-wrap gap-1">
                          {v.keywords.map((k) => (
                            <Chip key={k} size="sm" variant="flat">
                              {k}
                            </Chip>
                          ))}
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </AccordionItem>
            );
          })}
        </Accordion>
      )}

      <details className="text-xs text-default-500">
        <summary className="cursor-pointer">{t("ppAiSettings")}</summary>
        <div className="flex flex-col gap-2 mt-2">
          <Tabs
            size="sm"
            aria-label={t("ppAiSource")}
            selectedKey={cfg?.mode ?? "cloud"}
            onSelectionChange={(k) => setCfg({ ...cfg, mode: k as AiConfig["mode"] })}>
            <Tab key="cloud" title={t("ppCloud")} />
            <Tab key="byok" title={t("ppByok")} />
          </Tabs>
          {(cfg?.mode ?? "cloud") === "cloud" ? (
            <>
              <Input
                size="sm"
                label={t("ppCloudUrl")}
                placeholder="http://100.113.94.38:8795"
                value={cfg?.url ?? ""}
                onValueChange={(url) => setCfg({ ...cfg, url })}
              />
              <Input
                size="sm"
                type="password"
                label={t("ppCloudToken")}
                value={cfg?.token ?? ""}
                onValueChange={(token) => setCfg({ ...cfg, token })}
              />
            </>
          ) : (
            <>
              <Input
                size="sm"
                label={t("ppByokBase")}
                placeholder="https://api.openai.com/v1"
                value={cfg?.byokBase ?? ""}
                onValueChange={(byokBase) => setCfg({ ...cfg, byokBase })}
              />
              <Input
                size="sm"
                type="password"
                label={t("ppByokKey")}
                value={cfg?.byokKey ?? ""}
                onValueChange={(byokKey) => setCfg({ ...cfg, byokKey })}
              />
              <Input
                size="sm"
                label={t("ppByokModel")}
                placeholder="gpt-4o-mini / deepseek-chat …"
                value={cfg?.byokModel ?? ""}
                onValueChange={(byokModel) => setCfg({ ...cfg, byokModel })}
              />
            </>
          )}
        </div>
      </details>
    </div>
  );
};

export default AdaptPanel;
