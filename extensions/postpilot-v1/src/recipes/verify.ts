// PostPilot v1.0 — Browser WebCrypto Ed25519 Recipe Verifier.
// Verifies cloud-delivered JSON DOM Recipes against pinned SPKI public keys before activation.
import type { RecipeVerifyResult, SignedDomRecipeEnvelope } from "./types";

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

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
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

export async function verifyRecipeEnvelopeWeb(
  input: unknown,
  trustedKeys: Record<string, string>,
  minVersion = 0,
): Promise<RecipeVerifyResult> {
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
    const spkiBytes = base64ToBytes(spkiBase64);
    const key = await crypto.subtle.importKey("spki", spkiBytes, { name: "Ed25519" }, false, ["verify"]);
    const canonicalBytes = new TextEncoder().encode(canonicalizeJson(input.payload));
    const sigBytes = base64ToBytes(input.signatureBase64);
    const valid = await crypto.subtle.verify({ name: "Ed25519" }, key, sigBytes, canonicalBytes);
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
