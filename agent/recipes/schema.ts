// PostPilot v1.0 — Declarative Cloud DOM Recipe Schema & Ed25519 Verifier (Node).
// 100% Chrome Web Store MV3 compliant: pure declarative selector/action JSON, zero executable JS strings.
import { createPublicKey, verify as cryptoVerify } from "node:crypto";

export type EngineMode = "dom-recipe" | "biliup" | "cdp";
export type ContentKind = "video" | "article" | "dynamic";

export type DomRecipeStep =
  | {
      id: string;
      op: "wait_for_selector";
      selectors: string[];
      pierceShadow?: boolean;
      timeoutMs?: number;
      optional?: boolean;
    }
  | {
      id: string;
      op: "dismiss_if_present";
      selectors: string[];
      textIncludes?: string;
      timeoutMs?: number;
    }
  | {
      id: string;
      op: "upload_file";
      slot: "video" | "cover_vertical" | "cover_horizontal";
      selectors: string[];
      pierceShadow?: boolean;
      timeoutMs?: number;
    }
  | {
      id: string;
      op: "fill_text";
      field: "title" | "content" | "tags";
      selectors: string[];
      mode: "native_setter" | "contenteditable";
      pierceShadow?: boolean;
      timeoutMs?: number;
    }
  | {
      id: string;
      op: "set_schedule";
      strategy: "radio_datetime" | "weui_picker" | "wheel_picker" | "draft_only";
      toggleSelectors?: string[];
      inputSelectors?: string[];
      timeoutMs?: number;
    }
  | {
      id: string;
      op: "click_submit";
      action: "publish" | "save_draft";
      selectors: string[];
      pierceShadow?: boolean;
      waitEnabledMs?: number;
    }
  | {
      id: string;
      op: "verify_receipt";
      urlIncludes?: string[];
      textIncludes?: string[];
      manageUrl?: string;
      timeoutMs?: number;
    };

export interface CoverSlotSpec {
  id: string;
  ratio: "3:4" | "4:3" | "16:9";
  width: number;
  height: number;
  padColor: string;
}

export interface PlatformDomRecipe {
  platformId: string;
  displayName: string;
  kind: ContentKind;
  studioUrl: string;
  manageUrl: string;
  preferredEngine: EngineMode;
  fallbackEngine?: EngineMode;
  supportsNativeSchedule: boolean;
  verifiedPublish: boolean;
  limits: {
    maxTitleChars: number;
    maxContentChars: number;
    maxTags: number;
    cooldownSeconds: number;
  };
  coverSlots: CoverSlotSpec[];
  loginWallSelectors: string[];
  steps: DomRecipeStep[];
}

export interface DomRecipePayload {
  bundleVersion: number;
  platforms: PlatformDomRecipe[];
}

export interface SignedDomRecipeEnvelope {
  schema: "postpilot.dom-recipes/v1";
  version: number;
  issuedAt: string;
  keyId: string;
  payload: DomRecipePayload;
  signatureBase64: string;
}

export type RecipeVerifyResult =
  | { ok: true; envelope: SignedDomRecipeEnvelope }
  | {
      ok: false;
      code: "INVALID_SCHEMA" | "UNTRUSTED_KEY_ID" | "VERSION_ROLLBACK_REJECTED" | "SIGNATURE_INVALID" | "CRYPTO_ERROR";
      message: string;
    };

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const pairs = keys.filter((k) => obj[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`);
  return `{${pairs.join(",")}}`;
}

export function isValidEnvelopeShape(input: unknown): input is SignedDomRecipeEnvelope {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const doc = input as Record<string, unknown>;
  if (doc.schema !== "postpilot.dom-recipes/v1") return false;
  if (typeof doc.version !== "number" || !Number.isInteger(doc.version) || doc.version <= 0) return false;
  if (typeof doc.issuedAt !== "string" || !doc.issuedAt) return false;
  if (typeof doc.keyId !== "string" || !doc.keyId) return false;
  if (typeof doc.signatureBase64 !== "string" || doc.signatureBase64.length < 32) return false;
  const payload = doc.payload as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  if (payload.bundleVersion !== doc.version) return false;
  if (!Array.isArray(payload.platforms) || payload.platforms.length === 0) return false;
  return true;
}

export function verifyRecipeEnvelopeNode(
  input: unknown,
  trustedKeys: Record<string, string>,
  minVersion = 0,
): RecipeVerifyResult {
  if (!isValidEnvelopeShape(input)) {
    return { ok: false, code: "INVALID_SCHEMA", message: "Recipe envelope schema or payload shape is invalid." };
  }
  const spkiBase64 = trustedKeys[input.keyId];
  if (!spkiBase64) {
    return { ok: false, code: "UNTRUSTED_KEY_ID", message: `Untrusted recipe signing keyId: ${input.keyId}` };
  }
  if (minVersion > 0 && input.version < minVersion) {
    return {
      ok: false,
      code: "VERSION_ROLLBACK_REJECTED",
      message: `Recipe version ${input.version} is older than active floor ${minVersion}.`,
    };
  }
  try {
    const pubKey = createPublicKey({
      key: Buffer.from(spkiBase64, "base64"),
      format: "der",
      type: "spki",
    });
    const canonical = canonicalizeJson(input.payload);
    const sigBuf = Buffer.from(input.signatureBase64, "base64");
    const valid = cryptoVerify(null, Buffer.from(canonical, "utf8"), pubKey, sigBuf);
    if (!valid) {
      return { ok: false, code: "SIGNATURE_INVALID", message: "Ed25519 signature verification failed." };
    }
    return { ok: true, envelope: input };
  } catch (error) {
    return {
      ok: false,
      code: "CRYPTO_ERROR",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
