// ai-slot — 平台原生内嵌「点位置即生图」内容脚本（自适应·低维护四层）
//
// 0) 通用原语拦截：任何页面 enumerate 图片 file input，用 DataTransfer 程序化回填；
//    无 input 时降级为预览 + 拖拽(dragstart 带 File) + 下载 + 复制粘贴。
// 1) 声明式槽位配置：平台/槽位来自远端 profile（~postpilot/slot-profile → 后端 /v1/slot-profiles），
//    内置默认兜底；平台改版由后端热更配置，不发扩展新版。
// 2) 多级启发式匹配，绝不死：file-input → 可见文案 → aria/placeholder → 上传框几何比例 → 建议尺寸正则；
//    全失败 → 通用兜底浮层。
// 3) 匿名遥测：槽位命中/失败仅上报平台·槽位·阶段，不含内容/图片。
//
// 仅在你点击时调用生成并回填；不自动发布、不破坏平台原有交互。
import type { PlasmoCSConfig } from "plasmo";
import {
  DEFAULT_PROFILES,
  type PlatformProfile,
  type ProfileBundle,
  type SlotRule,
  pickProfile,
} from "~postpilot/slot-profiles.data";

export const config: PlasmoCSConfig = {
  matches: [
    "https://mp.weixin.qq.com/*",
    "https://creator.xiaohongshu.com/*",
    "https://www.xiaohongshu.com/*",
    "https://www.zhihu.com/*",
    "https://zhuanlan.zhihu.com/*",
    "https://channels.weixin.qq.com/*",
    "http://127.0.0.1/*",
    "http://localhost/*",
  ],
  run_at: "document_idle",
};

const ACTION_INLINE = "MULTIPOST_EXTENSION_INLINE_IMAGE";
const ACTION_PRICING = "MULTIPOST_EXTENSION_IMAGE_PRICING";
const ACTION_SOURCE_INFO = "MULTIPOST_EXTENSION_IMAGE_SOURCE_INFO";
const ACTION_PROFILES = "MULTIPOST_EXTENSION_SLOT_PROFILES";
const ACTION_TELEMETRY = "MULTIPOST_EXTENSION_SLOT_TELEMETRY";

function send<T = any>(action: string, data?: unknown): Promise<T> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ action, data }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: { code: "MESSAGE_FAILED", message: chrome.runtime.lastError.message } } as T);
          return;
        }
        resolve(resp as T);
      });
    } catch (error) {
      resolve({ ok: false, error: { code: "MESSAGE_FAILED", message: String(error) } } as T);
    }
  });
}

function b64ToFile(b64: string, mime: string, name: string): File {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], name, { type: mime || "image/png" });
}

function parseRatio(value?: string | null): number | null {
  if (!value) return null;
  const m = String(value).match(/^(\d+(?:\.\d+)?)\s*[:：/x]\s*(\d+(?:\.\d+)?)$/i);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a > 0 && b > 0 ? a / b : null;
  }
  return null;
}

function visibleText(el: Element): string {
  const t = (el as HTMLElement).innerText || el.textContent || "";
  return t.replace(/\s+/g, " ").trim();
}

function isVisible(el: Element | null): boolean {
  if (!el) return false;
  const h = el as HTMLElement;
  if (!h.isConnected) return false;
  const rect = h.getBoundingClientRect();
  if (rect.width < 1 && rect.height < 1) return false;
  try {
    const cs = getComputedStyle(h);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
  } catch {
    /* ignore */
  }
  return true;
}

function firstVisible(selectors?: string[]): Element | null {
  for (const sel of selectors || []) {
    let list: Element[] = [];
    try {
      list = [...document.querySelectorAll(sel)];
    } catch {
      continue;
    }
    for (const el of list) if (isVisible(el)) return el;
  }
  return null;
}

function closestVisible(el: Element | null): Element | null {
  let cur: Element | null = el;
  for (let i = 0; i < 7 && cur; i += 1) {
    if (isVisible(cur)) return cur;
    cur = cur.parentElement;
  }
  return el;
}

function findByText(texts?: string[]): Element | null {
  if (!texts || !texts.length) return null;
  const all = [...document.querySelectorAll<HTMLElement>("div,section,li,label,span,button,a")];
  for (const el of all) {
    const t = visibleText(el);
    if (t && t.length < 30 && textMatches(t, texts) && isVisible(el)) return el;
  }
  return null;
}

// ---------- 通用原语：枚举 + 回填 ----------
function imageFileInputs(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('input[type="file"]')].filter((input) => {
    const accept = (input.getAttribute("accept") || "").toLowerCase();
    return !accept || accept.includes("image") || accept.includes("*");
  });
}

function fillInput(input: HTMLInputElement, file: File): boolean {
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return Boolean(input.files && input.files.length > 0);
  } catch {
    return false;
  }
}

interface Located {
  rule: SlotRule;
  input?: HTMLInputElement;
  container?: Element;
  stage: "file-input" | "label" | "aria" | "box-ratio" | "suggest-regex" | "fallback";
}

function ancestorsUpTo(el: Element, depth = 4): Element[] {
  const out: Element[] = [];
  let cur: Element | null = el;
  for (let i = 0; i < depth && cur; i += 1) {
    out.push(cur);
    cur = cur.parentElement;
  }
  return out;
}

function textMatches(text: string, hints: string[]): boolean {
  const low = text.toLowerCase();
  return hints.some((h) => h && low.includes(String(h).toLowerCase()));
}

function locateSlot(rule: SlotRule, used: Set<HTMLInputElement>): Located {
  // 级 0：实测钩子选择器优先（profile 里的 fileInputSelectors / containerSelectors）
  for (const sel of rule.fileInputSelectors || []) {
    let found: HTMLInputElement | null = null;
    try {
      found = document.querySelector<HTMLInputElement>(sel);
    } catch {
      found = null;
    }
    if (found && !used.has(found)) {
      used.add(found);
      let container: Element = firstVisible(rule.containerSelectors) || closestVisible(found.parentElement) || found;
      if (!isVisible(container)) {
        const byText = findByText(rule.labelHints);
        if (byText) container = byText;
      }
      return { rule, input: found, container, stage: "file-input" };
    }
  }
  const inputs = imageFileInputs().filter((i) => !used.has(i));
  const hints = [...(rule.labelHints || []), ...(rule.ariaHints || [])];
  // 级 1：file-input —— 用邻近文案/aria 打分挑选
  let best: { input: HTMLInputElement; container: Element; score: number } | null = null;
  for (const input of inputs) {
    let score = 0;
    const aria = `${input.getAttribute("aria-label") || ""} ${input.getAttribute("placeholder") || ""} ${input.getAttribute("title") || ""} ${input.name || ""}`;
    if (textMatches(aria, hints)) score += 5;
    let container: Element = input;
    for (const anc of ancestorsUpTo(input, 4)) {
      const txt = visibleText(anc).slice(0, 200);
      if (textMatches(txt, hints)) {
        score += 3;
        container = anc;
        break;
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { input, container, score };
  }
  // 若只有一个候选 input 且未命中文案，也接管（通用兜底仍可直填）
  if (!best && inputs.length === 1) best = { input: inputs[0], container: inputs[0], score: 1 };
  if (best) {
    used.add(best.input);
    return { rule, input: best.input, container: best.container, stage: "file-input" };
  }
  // 级 2/3：可见文案 / aria 容器（可能是没有 input 的上传框 → 记下容器供浮层定位）
  const all = [...document.querySelectorAll<HTMLElement>("div,section,li,label,button,span")];
  for (const el of all) {
    const txt = visibleText(el);
    if (txt && txt.length < 40 && textMatches(txt, rule.labelHints || [])) {
      return { rule, container: el, stage: "label" };
    }
  }
  for (const el of document.querySelectorAll<HTMLElement>("[aria-label],[placeholder]")) {
    const a = `${el.getAttribute("aria-label") || ""} ${el.getAttribute("placeholder") || ""}`;
    if (textMatches(a, hints)) return { rule, container: el, stage: "aria" };
  }
  // 级 4：上传框几何比例
  const target = parseRatio(rule.ratio);
  if (target) {
    const tol = rule.boxRatioTolerance ?? 0.08;
    for (const el of document.querySelectorAll<HTMLElement>("div,section,label")) {
      const r = el.getBoundingClientRect();
      if (r.width >= 80 && r.height >= 40) {
        const ratio = r.width / r.height;
        if (Math.abs(ratio - target) / target <= tol) return { rule, container: el, stage: "box-ratio" };
      }
    }
  }
  // 级 5：建议尺寸正则
  if (rule.suggestedSizeRegex) {
    try {
      if (new RegExp(rule.suggestedSizeRegex, "i").test(document.body.innerText || "")) {
        return { rule, stage: "suggest-regex" };
      }
    } catch {
      /* 忽略非法正则 */
    }
  }
  return { rule, stage: "fallback" };
}

// ---------- 页面上下文 ----------
function readContext(profile: PlatformProfile): { title: string; body: string } {
  const q = (sels?: string[]): string => {
    for (const sel of sels || []) {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el) continue;
      const v = (el as HTMLInputElement).value ?? visibleText(el);
      if (v?.trim()) return v.trim();
    }
    return "";
  };
  const title = q(profile.contextHints?.titleSelectors) || document.title || "";
  const body =
    q(profile.contextHints?.bodySelectors) ||
    (document.querySelector('meta[name="description"]') as HTMLMetaElement)?.content ||
    "";
  return { title: title.slice(0, 120), body: body.slice(0, 400) };
}

// ---------- Shadow DOM UI ----------
const HOST_ATTR = "data-ai-slot-host";
const LAUNCHER_ATTR = "data-ai-launcher";
const SEL_BTN_ATTR = "data-ai-selection-btn";
function isOurNode(n: Node | null): boolean {
  return Boolean(
    n &&
      n.nodeType === 1 &&
      ((n as Element).hasAttribute(HOST_ATTR) ||
        (n as Element).hasAttribute(LAUNCHER_ATTR) ||
        (n as Element).hasAttribute(SEL_BTN_ATTR)),
  );
}

function shadowStyle(): string {
  return `
  :host{all:initial}
  .pp-btn{font:600 12px/1.2 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;display:inline-flex;align-items:center;gap:4px;padding:6px 10px;border-radius:8px;border:1px solid #6366f1;background:#eef2ff;color:#4338ca;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,.12)}
  .pp-btn:hover{background:#e0e7ff}
  .pp-launch{position:fixed;right:18px;bottom:84px;z-index:2147483000}
  .pp-panel{position:fixed;right:18px;bottom:126px;z-index:2147483001;width:300px;background:#fff;color:#111827;border:1px solid #e5e7eb;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.18);font:13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;padding:12px}
  .pp-panel h3{margin:0 0 8px;font-size:14px}
  .pp-row{display:flex;gap:6px;align-items:center;margin:6px 0}
  .pp-row label{flex:0 0 64px;color:#6b7280}
  .pp-panel select,.pp-panel textarea{width:100%;box-sizing:border-box;border:1px solid #d1d5db;border-radius:8px;padding:5px 6px;font:inherit}
  .pp-slots{display:flex;flex-direction:column;gap:6px;margin:8px 0}
  .pp-slot{display:flex;justify-content:space-between;align-items:center;border:1px solid #e5e7eb;border-radius:8px;padding:6px 8px;cursor:pointer}
  .pp-slot:hover{border-color:#6366f1;background:#f5f3ff}
  .pp-muted{color:#6b7280;font-size:12px}
  .pp-status{margin-top:8px;font-size:12px;color:#374151;min-height:16px}
  .pp-preview{margin-top:8px}
  .pp-preview img{width:100%;border-radius:8px;border:1px solid #eee}
  .pp-actions{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}
  a.pp-link{color:#4338ca;text-decoration:none;border:1px solid #c7d2fe;border-radius:8px;padding:5px 8px;font-size:12px;cursor:pointer}
  .pp-close{float:right;cursor:pointer;color:#9ca3af;border:none;background:none;font-size:16px}
  `;
}

function makeShadowHost(attr: string, value: string): { host: HTMLSpanElement; root: ShadowRoot } {
  const host = document.createElement("span");
  host.setAttribute(attr, value);
  host.style.display = "inline-block";
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = shadowStyle();
  root.appendChild(style);
  return { host, root };
}

interface PanelState {
  profile: PlatformProfile;
  slots: Located[];
  pricing: any;
  target: Located | null;
  root: ShadowRoot;
  host: HTMLSpanElement;
}

let panel: PanelState | null = null;
let sourceInfo: any = null;

// 商业档位名（与 T19 命名一致；面板不出现「引流档/标准档/旗舰档」等内部黑话）
const TIER_LABELS: Record<string, string> = {
  entry: "轻享版",
  standard: "专业版",
  flagship: "旗舰版",
  invisible: "隐形水印重绘",
};
const tierName = (id: string, fallback?: string) => TIER_LABELS[id] || fallback || id;

function tierOptions(pricing: any): { id: string; label: string; retail: number }[] {
  const tiers = pricing?.tiers || {};
  return Object.entries(tiers).map(([id, v]: [string, any]) => ({
    id,
    label: `${tierName(id, v?.name)} · ¥${Number(v.retail_cny).toFixed(2)}/张`,
    retail: Number(v.retail_cny),
  }));
}

function sourceReady(src: string): boolean {
  if (src === "byok") return Boolean(sourceInfo?.byok?.ready);
  if (src === "cli") return Boolean(sourceInfo?.cli?.ready);
  return true;
}
function sourceGuidance(src: string): string {
  if (src === "byok" && !sourceInfo?.byok?.ready) return "未配置自带 Key：请到 设置 → 自带 API Key 填写后再生成。";
  if (src === "cli" && !sourceInfo?.cli?.ready)
    return "未配置本地 CLI 桥：请到 设置 → 本地 CLI 桥配置（可选安装 companion）。";
  return "";
}
function buildSourceRow(defaultSource: string): { row: HTMLDivElement; sel: HTMLSelectElement } {
  const row = document.createElement("div");
  row.className = "pp-row";
  const lab = document.createElement("label");
  lab.textContent = "来源";
  const sel = document.createElement("select");
  sel.setAttribute("data-ai-field", "source");
  const opts: [string, string][] = [
    ["subscription", "订阅·计费"],
    ["byok", "自带Key·免费"],
    ["cli", "本地CLI·免费"],
  ];
  for (const [v, label] of opts) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = label;
    if (v === defaultSource) o.selected = true;
    sel.appendChild(o);
  }
  row.appendChild(lab);
  row.appendChild(sel);
  return { row, sel };
}

function toast(statusEl: HTMLElement | null, text: string, isError = false) {
  if (statusEl) {
    statusEl.textContent = text;
    statusEl.style.color = isError ? "#dc2626" : "#059669";
  }
}

async function doGenerate(
  state: PanelState,
  slot: Located,
  statusEl: HTMLElement | null,
  previewEl: HTMLElement | null,
  tierSel: HTMLSelectElement | null,
  sourceSel: string,
) {
  const tier = tierSel?.value || "standard";
  const source = sourceSel || "subscription";
  toast(statusEl, "生成中…");
  const context = readContext(state.profile);
  const resp = await send(ACTION_INLINE, {
    platform: state.profile.platform,
    slot: slot.rule.key,
    label: slot.rule.name,
    ratio: slot.rule.ratio,
    context,
    tier,
    source,
    draftId: `inline:${location.host}:${slot.rule.key}`,
  });
  if (!resp?.ok) {
    const code = resp?.error?.code || "GEN_FAILED";
    toast(statusEl, `生成失败（${code}），可重试或换档位。`, true);
    void send(ACTION_TELEMETRY, {
      platform: state.profile.platform,
      slot: slot.rule.key,
      stage: slot.stage,
      ok: false,
      code,
    });
    return;
  }
  const r = resp.result;
  const file = b64ToFile(r.bytesBase64, r.mime, `ai-${slot.rule.key}-${Date.now()}.png`);
  const cost = Number(r.usage?.retailCny ?? 0).toFixed(2);
  // 直填
  if (slot.input) {
    const ok = fillInput(slot.input, file);
    if (ok) {
      const costText = source === "subscription" ? `扣费 ¥${cost}` : "免费（自带来源）";
      toast(statusEl, `已填入「${slot.rule.name}」· ${costText}${r.deduped ? "（同参复用）" : ""}`);
      void send(ACTION_TELEMETRY, {
        platform: state.profile.platform,
        slot: slot.rule.key,
        stage: slot.stage,
        ok: true,
        mode: "fill",
      });
      if (previewEl) previewEl.innerHTML = "";
      return;
    }
  }
  // 兜底：预览 + 拖拽 + 下载 + 复制
  const costText2 = source === "subscription" ? `扣费 ¥${cost}` : "免费（自带来源）";
  toast(statusEl, `已生成（${costText2}）。该位置未找到可直填输入框，请拖拽/下载/粘贴到上传区。`);
  void send(ACTION_TELEMETRY, {
    platform: state.profile.platform,
    slot: slot.rule.key,
    stage: slot.stage,
    ok: false,
    mode: "fallback-preview",
  });
  if (previewEl) {
    previewEl.innerHTML = "";
    const url = URL.createObjectURL(file);
    const img = document.createElement("img");
    img.src = url;
    img.alt = slot.rule.name;
    img.draggable = true;
    img.addEventListener("dragstart", (event) => {
      // 携带真实 File，可直接拖到平台拖拽区
      event.dataTransfer?.setData("DownloadURL", `${file.type}:${file.name}:${url}`);
      try {
        event.dataTransfer?.items.add(file);
      } catch {
        /* 某些浏览器限制 */
      }
    });
    const actions = document.createElement("div");
    actions.className = "pp-actions";
    const dl = document.createElement("a");
    dl.className = "pp-link";
    dl.textContent = "下载图片";
    dl.href = url;
    dl.download = file.name;
    const copy = document.createElement("a");
    copy.className = "pp-link";
    copy.textContent = "复制图片";
    copy.onclick = async () => {
      try {
        const CI = (globalThis as any).ClipboardItem;
        if (!CI) throw new Error("ClipboardItem unavailable");
        const item = new CI({ [file.type]: file });
        await navigator.clipboard.write([item]);
        toast(statusEl, "已复制，可到上传区 Ctrl/⌘+V 粘贴。");
      } catch {
        toast(statusEl, "复制失败，请用下载或拖拽。", true);
      }
    };
    previewEl.appendChild(img);
    previewEl.appendChild(actions);
    actions.appendChild(dl);
    actions.appendChild(copy);
  }
}

function openPanel(profile: PlatformProfile, slots: Located[], targetKey?: string) {
  if (panel) {
    panel.host.remove();
    panel = null;
  }
  // 关闭可能残留的「基于选中段落」面板，避免串味
  document.querySelectorAll('[data-ai-launcher="selection-panel"]').forEach((el) => el.remove());
  const { host, root } = makeShadowHost(LAUNCHER_ATTR, "panel");
  document.documentElement.appendChild(host);
  const card = document.createElement("div");
  card.className = "pp-panel";
  card.setAttribute("data-ai-panel", "1");
  const title = document.createElement("h3");
  title.textContent = `✨ AI 配图 · ${profile.name}`;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "pp-close";
  close.textContent = "×";
  close.setAttribute("data-ai-action", "close");
  close.onclick = () => {
    host.remove();
    panel = null;
  };
  title.appendChild(close);
  card.appendChild(title);

  const risk = document.createElement("div");
  risk.className = "pp-muted";
  risk.textContent = profile.risk || "";
  risk.setAttribute("data-ai-risk", "1");
  card.appendChild(risk);

  const slotsBox = document.createElement("div");
  slotsBox.className = "pp-slots";
  slotsBox.setAttribute("data-ai-slots", "1");
  const status = document.createElement("div");
  status.className = "pp-status";
  status.setAttribute("data-ai-status", "1");
  const preview = document.createElement("div");
  preview.className = "pp-preview";
  preview.setAttribute("data-ai-preview", "1");

  const state: PanelState = { profile, slots, pricing: null, target: null, root, host };
  panel = state;

  const renderTarget = (key: string) => {
    slotsBox.querySelectorAll(".pp-slot").forEach((el) => el.removeAttribute("data-ai-selected"));
    const chosen = slots.find((s) => s.rule.key === key) || slots[0] || null;
    state.target = chosen;
    if (chosen) renderForm(chosen);
  };

  const renderForm = (slot: Located) => {
    // 清掉旧表单，重绘
    card.querySelectorAll("[data-ai-form]").forEach((el) => el.remove());
    const form = document.createElement("div");
    form.setAttribute("data-ai-form", "1");

    const { row: rowSource, sel: sourceSel } = buildSourceRow(sourceInfo?.preferred || "subscription");
    const guide = document.createElement("div");
    guide.className = "pp-muted";
    guide.setAttribute("data-ai-guide", "1");

    const rowTier = document.createElement("div");
    rowTier.className = "pp-row";
    const lab = document.createElement("label");
    lab.textContent = "档位";
    const sel = document.createElement("select");
    sel.setAttribute("data-ai-field", "tier");
    const opts = tierOptions(state.pricing);
    for (const o of opts) {
      const opt = document.createElement("option");
      opt.value = o.id;
      opt.textContent = o.label;
      if (o.id === "entry") opt.selected = true;
      sel.appendChild(opt);
    }
    rowTier.appendChild(lab);
    rowTier.appendChild(sel);
    const price = document.createElement("div");
    price.className = "pp-muted";
    price.setAttribute("data-ai-price", "1");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pp-btn";
    btn.setAttribute("data-ai-action", "generate");
    btn.textContent = `生成并填入「${slot.rule.name}」`;
    const update = () => {
      const src = sourceSel.value;
      const ready = sourceReady(src);
      guide.textContent = sourceGuidance(src);
      if (src === "subscription") {
        const o = opts.find((x) => x.id === sel.value);
        price.textContent = o
          ? `预计费用 ¥${o.retail.toFixed(2)}/张（${slot.rule.name} ${slot.rule.ratio || ""}）`
          : "预计费用 —（资费标准加载中）";
        btn.disabled = !o;
      } else {
        price.textContent = "免费（不计我方额度）";
        btn.disabled = !ready;
      }
    };
    sel.onchange = update;
    sourceSel.onchange = update;
    update();
    btn.onclick = () => void doGenerate(state, slot, status, preview, sel, sourceSel.value);
    form.appendChild(rowSource);
    form.appendChild(guide);
    form.appendChild(rowTier);
    form.appendChild(price);
    form.appendChild(btn);
    form.appendChild(status);
    form.appendChild(preview);
    card.appendChild(form);
  };

  for (const slot of slots) {
    const row = document.createElement("div");
    row.className = "pp-slot";
    row.setAttribute("data-ai-slot", slot.rule.key);
    const left = document.createElement("span");
    left.textContent = `${slot.rule.name} · ${slot.rule.ratio || ""}`;
    const right = document.createElement("span");
    right.className = "pp-muted";
    right.textContent = slot.input ? "可直填" : "拖拽/粘贴兜底";
    row.appendChild(left);
    row.appendChild(right);
    if (targetKey && slot.rule.key === targetKey) row.setAttribute("data-ai-selected", "1");
    row.onclick = () => renderTarget(slot.rule.key);
    slotsBox.appendChild(row);
  }
  card.appendChild(slotsBox);

  host.shadowRoot!.appendChild(card);
  renderTarget(targetKey || slots[0]?.rule.key || "");

  // 拉价格册（后台），随后重绘当前目标表单以显示预估
  void (async () => {
    try {
      const si = await send(ACTION_SOURCE_INFO);
      if (si?.ok) sourceInfo = si;
    } catch {
      /* ignore */
    }
    const resp = await send(ACTION_PRICING);
    state.pricing = resp?.pricing || null;
    const initial = targetKey ? slots.find((s) => s.rule.key === targetKey) : slots[0];
    if (initial) renderForm(initial);
    else if (!resp?.configured) toast(status, "尚未配置生图服务（设置 → AI 生图服务）。", true);
    state.target = initial || null;
  })();
}

// ---------- 扫描 + 注入 ----------
let currentProfile: PlatformProfile | null = null;
let currentSlots: Located[] = [];

function clearInjected() {
  document.querySelectorAll(`[${HOST_ATTR}]`).forEach((el) => el.remove());
  document.querySelectorAll(`[${LAUNCHER_ATTR}="launcher"],[${LAUNCHER_ATTR}="panel"]`).forEach((el) => {
    if (el !== panel?.host) el.remove();
  });
}

function injectSlotButtons(slots: Located[]): number {
  let injected = 0;
  for (const slot of slots) {
    let anchor = slot.container || slot.input;
    if (!anchor) continue;
    // 锚点必须可见；隐藏的通用 input 需上浮到可见容器/文案附近
    if (!isVisible(anchor)) {
      anchor = closestVisible(anchor) || findByText(slot.rule.labelHints) || null;
    }
    if (!anchor) continue;
    const { host, root } = makeShadowHost(HOST_ATTR, slot.rule.key);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pp-btn";
    btn.setAttribute("data-ai-action", "slot-open");
    btn.textContent = "✨ AI 配图";
    btn.title = `${slot.rule.name} · ${slot.rule.ratio || ""}`;
    btn.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      openPanel(currentProfile!, currentSlots, slot.rule.key);
    };
    root.appendChild(btn);
    try {
      anchor.insertAdjacentElement("afterend", host);
      injected += 1;
    } catch {
      /* 插入失败则不计数，交给 FAB 兜底 */
    }
  }
  return injected;
}

function injectLauncher() {
  if (document.querySelector(`[${LAUNCHER_ATTR}="launcher"]`)) return;
  const { host, root } = makeShadowHost(LAUNCHER_ATTR, "launcher");
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "pp-btn pp-launch";
  btn.setAttribute("data-ai-action", "launcher-open");
  btn.textContent = "✨ AI 配图";
  btn.onclick = () => openPanel(currentProfile!, currentSlots);
  root.appendChild(btn);
  document.documentElement.appendChild(host);
}

function resolveProfile(): PlatformProfile | null {
  const bundle: ProfileBundle = DEFAULT_PROFILES; // 先用内置；随后异步替换为远端 bundle
  // 测试夹具：html[data-ai-slot-platform] 强制指定平台
  const forced = document.documentElement.getAttribute("data-ai-slot-platform");
  if (forced) return bundle.profiles.find((p) => p.platform === forced || p.id === forced) || null;
  return pickProfile(bundle, location.href);
}

// 用远端 bundle 覆盖
let remoteBundle: ProfileBundle | null = null;
function resolveProfileWith(bundle: ProfileBundle): PlatformProfile | null {
  const forced = document.documentElement.getAttribute("data-ai-slot-platform");
  if (forced) return bundle.profiles.find((p) => p.platform === forced || p.id === forced) || null;
  return pickProfile(bundle, location.href);
}

let scanTimer: number | undefined;
let suppressMutations = false;
function scheduleScan() {
  window.clearTimeout(scanTimer);
  scanTimer = window.setTimeout(() => {
    const profile = remoteBundle ? resolveProfileWith(remoteBundle) : resolveProfile();
    if (!profile) return;
    currentProfile = profile;
    markDom(profile);
    const used = new Set<HTMLInputElement>();
    const slots = profile.slots.map((rule) => locateSlot(rule, used));
    currentSlots = slots;
    suppressMutations = true;
    clearInjected();
    const anchored = injectSlotButtons(slots.filter((s) => s.stage !== "fallback" && (s.container || s.input)));
    // 全局兜底 FAB：仅当没有任何可见锚点时出现
    if (anchored === 0) injectLauncher();
    else document.querySelectorAll(`[${LAUNCHER_ATTR}="launcher"]`).forEach((el) => el.remove());
    attachEditorListeners();
    setTimeout(() => {
      suppressMutations = false;
    }, 0);
    for (const s of slots) {
      if (s.stage === "fallback" || s.stage === "suggest-regex") {
        void send(ACTION_TELEMETRY, { platform: profile.platform, slot: s.rule.key, stage: s.stage, ok: false });
      }
    }
  }, 400);
}

const editorListenersSeen = new WeakSet<Element>();
function attachEditorListeners() {
  const eds = [...document.querySelectorAll<HTMLElement>('[contenteditable="true"], .ProseMirror')];
  for (const el of eds) {
    if (editorListenersSeen.has(el)) continue;
    editorListenersSeen.add(el);
    el.addEventListener("mouseup", () => window.setTimeout(updateSelection, 80), true);
    el.addEventListener("keyup", () => window.setTimeout(updateSelection, 140), true);
  }
}

function markDom(profile: PlatformProfile | null) {
  try {
    document.documentElement.setAttribute("data-ai-slot-version", remoteBundle?.version || DEFAULT_PROFILES.version);
    if (profile) document.documentElement.setAttribute("data-ai-slot-profile", profile.platform);
  } catch {
    /* ignore */
  }
}

// ---------- 正文圈选 → AI 配图 → inline 插入 ----------
let selBtnHost: HTMLSpanElement | null = null;
let selRange: Range | null = null;
let selText = "";
let selEditable: HTMLElement | null = null;

function editableOf(node: Node | null): HTMLElement | null {
  let el: Node | null = node;
  if (el && el.nodeType === 3) el = el.parentNode; // 选区常落在文本节点上，先上移到元素
  while (el && el.nodeType === 1) {
    const h = el as HTMLElement;
    if (h.isContentEditable || h.getAttribute?.("contenteditable") === "true" || h.classList?.contains("ProseMirror"))
      return h;
    el = h.parentNode;
  }
  return null;
}

function hideSelBtn() {
  if (selBtnHost) selBtnHost.style.display = "none";
}

function updateSelection() {
  try {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return hideSelBtn();
    const text = sel.toString().replace(/\s+/g, " ").trim();
    if (text.length < 2) return hideSelBtn();
    const range = sel.getRangeAt(0);
    const editable = editableOf(range.commonAncestorContainer) || editableOf(sel.anchorNode);
    if (!editable) return hideSelBtn();
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return hideSelBtn();
    selText = text.slice(0, 300);
    selRange = range.cloneRange();
    selEditable = editable;
    showSelBtn(rect);
  } catch {
    /* ignore */
  }
}

function showSelBtn(rect: DOMRect) {
  const { host } = ensureSelBtn();
  host.style.display = "inline-block";
  host.style.left = `${Math.min(window.innerWidth - 240, Math.max(8, rect.left))}px`;
  host.style.top = `${Math.max(8, rect.top - 42)}px`;
}

function ensureSelBtn(): { host: HTMLSpanElement; root: ShadowRoot } {
  if (selBtnHost?.shadowRoot) return { host: selBtnHost, root: selBtnHost.shadowRoot };
  const { host, root } = makeShadowHost("data-ai-selection-btn", "1");
  host.style.position = "fixed";
  host.style.zIndex = "2147483002";
  host.style.display = "none";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "pp-btn";
  btn.setAttribute("data-ai-action", "selection-open");
  btn.textContent = "✨ AI 配图（基于选中段落）";
  btn.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    openSelectionPanel();
  };
  root.appendChild(btn);
  document.documentElement.appendChild(host);
  selBtnHost = host;
  return { host, root };
}

function openSelectionPanel() {
  if (!selText || !selEditable) return;
  // 关闭可能残留的「槽位面板」（封面/正文位选项），圈选面板只保留：基于选中段落 + 比例 + 档位 + 预计费用 + 生成并插入
  if (panel) {
    panel.host.remove();
    panel = null;
  }
  document
    .querySelectorAll('[data-ai-launcher="panel"],[data-ai-launcher="selection-panel"]')
    .forEach((el) => el.remove());
  const profile = currentProfile;
  const title = profile ? readContext(profile).title : document.title;
  const capturedRange = selRange;
  const capturedEditable = selEditable;
  const capturedText = selText;
  const { host, root } = makeShadowHost("data-ai-launcher", "selection-panel");
  const card = document.createElement("div");
  card.className = "pp-panel";
  card.setAttribute("data-ai-panel", "1");
  card.setAttribute("data-ai-selection", "1");
  const h3 = document.createElement("h3");
  h3.textContent = "✨ AI 配图 · 基于选中段落";
  const x = document.createElement("button");
  x.type = "button";
  x.className = "pp-close";
  x.textContent = "×";
  x.setAttribute("data-ai-action", "close");
  x.onclick = () => host.remove();
  h3.appendChild(x);
  card.appendChild(h3);
  const selInfo = document.createElement("div");
  selInfo.className = "pp-muted";
  selInfo.setAttribute("data-ai-selected-text", "1");
  selInfo.textContent = `选中：${capturedText.slice(0, 60)}…`;
  card.appendChild(selInfo);
  const ratioLine = document.createElement("div");
  ratioLine.className = "pp-muted";
  ratioLine.setAttribute("data-ai-ratio", "1");
  ratioLine.textContent = "比例：智能适配（正文配图，按内容自适应）";
  card.appendChild(ratioLine);
  const { row: rowSource2, sel: sourceSel2 } = buildSourceRow(sourceInfo?.preferred || "subscription");
  const guide2 = document.createElement("div");
  guide2.className = "pp-muted";
  guide2.setAttribute("data-ai-guide", "1");
  card.appendChild(rowSource2);
  card.appendChild(guide2);
  const row = document.createElement("div");
  row.className = "pp-row";
  const lab = document.createElement("label");
  lab.textContent = "档位";
  const tierSel = document.createElement("select");
  tierSel.setAttribute("data-ai-field", "tier");
  row.appendChild(lab);
  row.appendChild(tierSel);
  const price = document.createElement("div");
  price.className = "pp-muted";
  price.setAttribute("data-ai-price", "1");
  const status = document.createElement("div");
  status.className = "pp-status";
  status.setAttribute("data-ai-status", "1");
  const genBtn = document.createElement("button");
  genBtn.type = "button";
  genBtn.className = "pp-btn";
  genBtn.setAttribute("data-ai-action", "selection-generate");
  genBtn.textContent = "生成并插入到此处";
  card.appendChild(row);
  card.appendChild(price);
  card.appendChild(genBtn);
  card.appendChild(status);
  root.appendChild(card);
  document.documentElement.appendChild(host);
  hideSelBtn();

  let opts: { id: string; retail: number }[] = [];
  const upd = () => {
    const src = sourceSel2.value;
    guide2.textContent = sourceGuidance(src);
    if (src === "subscription") {
      const o = opts.find((o) => o.id === tierSel.value);
      price.textContent = o
        ? `预计费用 ¥${o.retail.toFixed(2)}/张（正文配图，基于选中段落）`
        : "预计费用 —（资费标准加载中）";
      genBtn.disabled = !o;
    } else {
      price.textContent = "免费（不计我方额度）";
      genBtn.disabled = !sourceReady(src);
    }
  };
  void (async () => {
    try {
      const si = await send(ACTION_SOURCE_INFO);
      if (si?.ok) sourceInfo = si;
    } catch {
      /* ignore */
    }
    const pr = await send(ACTION_PRICING);
    opts = (tierOptions(pr?.pricing) || []).map((o: any) => ({ id: o.id, retail: Number(o.retail) }));
    for (const o of opts) {
      const op = document.createElement("option");
      op.value = o.id;
      op.textContent = `${tierName(o.id)} · ¥${o.retail.toFixed(2)}/张`;
      if (o.id === "entry") op.selected = true;
      tierSel.appendChild(op);
    }
    upd();
  })();
  tierSel.onchange = upd;
  sourceSel2.onchange = upd;
  genBtn.onclick = async () => {
    const tier = tierSel.value || "entry";
    status.textContent = "生成中…";
    status.style.color = "#374151";
    const resp = await send(ACTION_INLINE, {
      platform: profile?.platform || "微信公众号",
      slot: "body_image",
      label: "正文配图",
      ratio: "free",
      context: { title, body: capturedText },
      tier,
      source: sourceSel2.value,
      draftId: `inline-sel:${location.host}:${Date.now()}`,
    });
    if (!resp?.ok) {
      status.textContent = `生成失败（${resp?.error?.code || "GEN_FAILED"}）`;
      status.style.color = "#dc2626";
      return;
    }
    const r = resp.result;
    const file = b64ToFile(r.bytesBase64, r.mime, `ai-inline-${Date.now()}.png`);
    const cost = Number(r.usage?.retailCny ?? 0).toFixed(2);
    const costText = sourceSel2.value === "subscription" ? `扣费 ¥${cost}` : "免费（自带来源）";
    const ok = await insertInline(file, capturedRange, capturedEditable);
    status.textContent = ok ? `已插入正文 · ${costText}` : `已复制/下载，请手动插入 · ${costText}`;
    status.style.color = ok ? "#059669" : "#b45309";
    void send(ACTION_TELEMETRY, {
      platform: profile?.platform,
      slot: "body_image",
      stage: "selection",
      ok,
      mode: ok ? "inline-dom" : "download",
    });
  };
}

async function insertInline(file: File, range: Range | null, editable: HTMLElement | null): Promise<boolean> {
  // 1) 写入剪贴板：富文本编辑器（含微信）可 ⌘/Ctrl+V 粘贴，微信会自动上传正文图
  try {
    const CI = (globalThis as any).ClipboardItem;
    if (CI && navigator.clipboard) await navigator.clipboard.write([new CI({ [file.type]: file })]);
  } catch {
    /* ignore */
  }
  // 2) DOM inline 插入到原选区（mock / 多数 contenteditable 可即时生效）
  try {
    const url = URL.createObjectURL(file);
    const img = document.createElement("img");
    img.src = url;
    img.alt = "AI 配图";
    img.setAttribute("data-pp-ai", "1");
    img.style.maxWidth = "100%";
    if (range && editable && editable.contains(range.commonAncestorContainer)) {
      range.deleteContents();
      range.insertNode(img);
      const after = document.createRange();
      after.setStartAfter(img);
      after.collapse(true);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(after);
      }
    } else if (editable) {
      editable.appendChild(img);
    } else {
      return false;
    }
    editable?.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertContent" }));
    return true;
  } catch {
    return false;
  }
}

function initSelection() {
  let timer: number | undefined;
  document.addEventListener("selectionchange", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(updateSelection, 180);
  });
  document.addEventListener("mouseup", () => window.setTimeout(updateSelection, 120), true);
}

async function init() {
  const resp = await send<{ ok: boolean; bundle?: ProfileBundle }>(ACTION_PROFILES, { force: true });
  if (resp?.ok && resp.bundle?.profiles?.length) remoteBundle = resp.bundle;
  const p0 = remoteBundle ? resolveProfileWith(remoteBundle) : resolveProfile();
  markDom(p0);
  scheduleScan();
  initSelection();
  attachEditorListeners();
  void send(ACTION_SOURCE_INFO).then((r: any) => {
    if (r?.ok) sourceInfo = r;
  });
  // DOM 变更 / SPA 路由 → 防抖重扫
  const mo = new MutationObserver((mutations) => {
    if (suppressMutations) return;
    // 忽略扩展自身注入/打开的节点（否则会自触发重扫，把已打开的浮层清掉）
    const relevant = mutations.some((m) => {
      const nodes = [...m.addedNodes, ...m.removedNodes];
      if (!nodes.length) return true;
      return nodes.some((n) => !isOurNode(n));
    });
    if (relevant) scheduleScan();
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", scheduleScan);
  window.addEventListener("hashchange", scheduleScan);
  // 暴露只读诊断（隔离世界内，供扩展页/调试；不影响页面）
  try {
    (window as any).__ppAiSlot = {
      version: () => remoteBundle?.version || DEFAULT_PROFILES.version,
      profile: () => currentProfile?.platform || null,
      slots: () => currentSlots.map((s) => ({ key: s.rule.key, stage: s.stage, hasInput: Boolean(s.input) })),
      rescan: scheduleScan,
      open: () => currentProfile && openPanel(currentProfile, currentSlots),
    };
  } catch {
    /* ignore */
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void init(), { once: true });
} else {
  void init();
}
