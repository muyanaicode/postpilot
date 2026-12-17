// PostPilot v1.0 — Declarative DOM Recipe Types (Browser Extension Runtime).
// Author: MuYan AI (MIT). Pure declarative JSON — zero executable remote code.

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

export interface SignedDomRecipeEnvelope {
  schema: "postpilot.dom-recipes/v1";
  version: number;
  issuedAt: string;
  keyId: string;
  payload: {
    bundleVersion: number;
    platforms: PlatformDomRecipe[];
  };
  signatureBase64: string;
}

export type RecipeVerifyResult =
  | { ok: true; envelope: SignedDomRecipeEnvelope }
  | {
      ok: false;
      code: "INVALID_SCHEMA" | "UNTRUSTED_KEY_ID" | "VERSION_ROLLBACK_REJECTED" | "SIGNATURE_INVALID" | "CRYPTO_ERROR";
      message: string;
    };
