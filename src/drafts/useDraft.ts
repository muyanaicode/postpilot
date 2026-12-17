import { useCallback, useEffect, useRef, useState } from "react";
import { STAGED_DRAFT_STORAGE_KEY } from "~postpilot/gtm";
import { uiError } from "~postpilot/i18n";
import { commitDraft, getDraft, listDrafts } from "./storage";
import type { Draft } from "./types";

export const ACTIVE_KEY = "postpilot.workbench.active";
export const JOURNAL_PREFIX = "postpilot.workbench.pending.";
export const FRESH_KEY = "postpilot.workbench.fresh";
export const isFreshStart = () => localStorage.getItem(FRESH_KEY) !== "false";

export function emptyDraft(contentType: Draft["contentType"] = "dynamic"): Draft {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title: "",
    content: "",
    tags: [],
    contentType,
    platforms: [],
    variants: {},
    media: [],
    status: "draft",
    createdAt: now,
    updatedAt: now,
    version: 0,
    autoSave: true,
    autoPublish: false,
  };
}

export function useDraft() {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "saving" | "saved" | "error">("loading");
  const [error, setError] = useState<Error | null>(null);
  const [recoveries, setRecoveries] = useState<{ key: string; draft: Draft }[]>([]);
  const current = useRef<Draft | null>(null);
  const revisions = useRef(new Map<string, number>());
  const queue = useRef<Promise<void>>(Promise.resolve());
  const failure = useRef<Error | null>(null);
  const edit = useRef(0);
  const session = useRef(crypto.randomUUID());

  const show = useCallback((value: Draft) => {
    current.current = value;
    revisions.current.set(value.id, value.version);
    setDraft(value);
    setState(value.version ? "saved" : "ready");
    setError(null);
    failure.current = null;
    try {
      sessionStorage.setItem(ACTIVE_KEY, value.id);
      localStorage.setItem(ACTIVE_KEY, value.id);
    } catch (cause) {
      console.error("PostPilot active draft pointer failed", cause instanceof Error ? cause.name : "Error");
      setError(uiError("wsPointerFailed"));
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const pending: { key: string; draft: Draft }[] = [];
      let invalidRecord = false;
      for (const key of Object.keys(localStorage).filter((key) => key.startsWith(JOURNAL_PREFIX))) {
        try {
          const raw = JSON.parse(localStorage.getItem(key) || "null") as Draft | null;
          if (
            !raw ||
            typeof raw.id !== "string" ||
            typeof raw.title !== "string" ||
            typeof raw.content !== "string" ||
            !["dynamic", "article", "video", "podcast"].includes(raw.contentType) ||
            !Array.isArray(raw.platforms) ||
            !raw.variants ||
            typeof raw.variants !== "object"
          )
            throw new Error("Invalid recovery record");
          pending.push({ key, draft: raw });
        } catch (cause) {
          invalidRecord = true;
          console.error("PostPilot recovery record unreadable", cause instanceof Error ? cause.name : "Error");
        }
      }
      const hashParams =
        typeof location !== "undefined" ? new URLSearchParams(location.hash.slice(1)) : new URLSearchParams();
      let stagedId = hashParams.get("draft");
      if (!stagedId && typeof chrome !== "undefined" && chrome.storage?.local) {
        try {
          const bag = await chrome.storage.local.get(STAGED_DRAFT_STORAGE_KEY);
          if (typeof bag?.[STAGED_DRAFT_STORAGE_KEY] === "string" && bag[STAGED_DRAFT_STORAGE_KEY]) {
            stagedId = bag[STAGED_DRAFT_STORAGE_KEY];
          }
        } catch {
          // Ignore storage read failure in non-extension contexts
        }
      }
      if (stagedId) {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          void chrome.storage.local.remove(STAGED_DRAFT_STORAGE_KEY).catch(() => undefined);
        }
        const stagedDraft = await getDraft(stagedId);
        if (stagedDraft && mounted) {
          try {
            localStorage.setItem(FRESH_KEY, "false");
          } catch {
            // Ignore localStorage quota error
          }
          if (hashParams.has("draft") && typeof history !== "undefined") {
            hashParams.delete("draft");
            const nextHash = hashParams.toString();
            history.replaceState(null, "", nextHash ? `#${nextHash}` : "#view=workbench");
          }
          setRecoveries([]);
          show(stagedDraft);
          return;
        }
      }
      const startFresh = isFreshStart();
      const id = startFresh ? null : (sessionStorage.getItem(ACTIVE_KEY) ?? localStorage.getItem(ACTIVE_KEY));
      const saved = id ? await getDraft(id) : undefined;
      if (mounted) {
        setRecoveries(startFresh ? [] : pending);
        show(startFresh ? emptyDraft() : (saved ?? emptyDraft()));
        if (!startFresh && invalidRecord) setError(uiError("wsRecoveryUnreadable"));
      }
    })().catch((cause: Error) => {
      console.error("PostPilot draft loading failed", cause.name);
      if (mounted) {
        setError(cause);
        setState("error");
      }
    });
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== "local") return;
      const nextId = changes[STAGED_DRAFT_STORAGE_KEY]?.newValue;
      if (typeof nextId !== "string" || !nextId) return;
      void chrome.storage.local.remove(STAGED_DRAFT_STORAGE_KEY).catch(() => undefined);
      void getDraft(nextId)
        .then((staged) => {
          if (staged && mounted) {
            try {
              localStorage.setItem(FRESH_KEY, "false");
            } catch {
              // Ignore localStorage quota error
            }
            show(staged);
          }
        })
        .catch(() => undefined);
    };
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(onStorageChanged);
    }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (document.documentElement.dataset.draftPending === "true") event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      mounted = false;
      window.removeEventListener("beforeunload", beforeUnload);
      if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(onStorageChanged);
      }
    };
  }, [show]);

  const save = useCallback((value: Draft) => {
    const sequence = ++edit.current;
    const key = `${JOURNAL_PREFIX}${session.current}.${value.id}`;
    let journalError: Error | null = null;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      journalError = uiError("wsRecoveryFull");
    }
    current.current = value;
    setDraft(value);
    setState("saving");
    setError(journalError);
    document.documentElement.dataset.draftPending = "true";
    queue.current = queue.current
      .then(async () => {
        if (failure.current) throw failure.current;
        const committed = await commitDraft(value, revisions.current.get(value.id) ?? value.version);
        revisions.current.set(value.id, committed.version);
        if (current.current?.id === value.id) {
          current.current = { ...current.current, version: committed.version, updatedAt: committed.updatedAt };
          setDraft(current.current);
        }
        if (edit.current === sequence) {
          localStorage.removeItem(key);
          document.documentElement.dataset.draftPending = "false";
          setState("saved");
          setError(null);
        }
      })
      .catch((cause: Error) => {
        failure.current = cause;
        setState("error");
        setError(cause || uiError("wsSaveFailed"));
        console.error("PostPilot draft save failed", cause.name);
      });
  }, []);

  const update = useCallback(
    (patch: Partial<Draft>) => {
      if (current.current) save({ ...current.current, ...patch });
    },
    [save],
  );

  const flush = useCallback(async () => {
    await queue.current;
    if (failure.current) throw failure.current;
  }, []);

  const open = useCallback(
    async (value: Draft) => {
      await flush();
      show(value.version ? ((await getDraft(value.id)) ?? value) : value);
    },
    [flush, show],
  );
  const changeKind = useCallback(
    async (kind: Draft["contentType"]) => {
      await flush();
      const drafts = await listDrafts();
      show(drafts.find((item) => item.contentType === kind && item.status !== "archived") ?? emptyDraft(kind));
    },
    [flush, show],
  );
  const recover = useCallback(
    async (item: { key: string; draft: Draft }) => {
      await flush();
      const copy = {
        ...item.draft,
        id: crypto.randomUUID(),
        version: 0,
        status: "draft" as const,
        createdAt: Date.now(),
        autoPublish: false,
        publicationVersion: undefined,
        publishResults: undefined,
        publishedAt: undefined,
      };
      show(copy);
      save(copy);
      await flush();
      localStorage.removeItem(item.key);
      setRecoveries((items) => items.filter((entry) => entry.key !== item.key));
    },
    [flush, save, show],
  );

  const fork = useCallback(async () => {
    await queue.current;
    if (!current.current) return;
    const copy = {
      ...current.current,
      id: crypto.randomUUID(),
      version: 0,
      createdAt: Date.now(),
      autoPublish: false,
      status: "draft" as const,
      publicationVersion: undefined,
      publishResults: undefined,
      publishedAt: undefined,
    };
    show(copy);
    save(copy);
    await flush();
  }, [flush, save, show]);

  return { draft, current, state, error, recoveries, update, save, flush, open, changeKind, recover, fork };
}
