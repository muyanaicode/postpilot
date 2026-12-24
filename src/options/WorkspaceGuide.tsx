import { useState } from "react";
import { t } from "~postpilot/i18n";

export default function WorkspaceGuide({ onStep }: { onStep: (step: number) => void }) {
  const [open, setOpen] = useState(() => localStorage.getItem("postpilot.guide.closed") === "false");
  return (
    <section className="pp-guide" aria-label={t("wsGuideTitle")}>
      <ol className="pp-steps">
        {["wsStep1", "wsStep2", "wsStep3", "wsStep4"].map((key, index) => (
          <li key={key}>
            <button
              type="button"
              data-variant="secondary"
              data-guide-step={index + 1}
              onClick={() => onStep(index + 1)}>
              <span>{index + 1}</span>
              {t(key)}
            </button>
          </li>
        ))}
      </ol>
      <details
        open={open}
        onToggle={(event) => {
          const value = event.currentTarget.open;
          setOpen(value);
          localStorage.setItem("postpilot.guide.closed", String(!value));
        }}>
        <summary>{t("wsGuide")}</summary>
        <div className="pp-guide-diagram">
          <div className="pp-guide-master">{t("wsGuideMaster")}</div>
          <span className="pp-guide-arrow" aria-hidden="true">
            →
          </span>
          <div className="pp-guide-branches">
            <p>{t("wsGuideInherited")}</p>
            <p>{t("wsGuideOverride")}</p>
            <p>{t("wsGuideSeparate")}</p>
          </div>
        </div>
        <p>{t("wsGuideHelp")}</p>
        <p className="pp-muted">{t("wsGuideAI")}</p>
      </details>
    </section>
  );
}
