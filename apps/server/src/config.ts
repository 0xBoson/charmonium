import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  randomBytes,
  scryptSync,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import type { VenueEnv, VenueCredentials } from "@charmonium/venues";

/**
 * Local credential storage for the pasted trade-scoped API key.
 *
 * V1 stores creds in a gitignored file. When CHARMONIUM_PASSPHRASE is set, the
 * secret is encrypted at rest with AES-256-GCM (key derived via scrypt). Without
 * a passphrase we still persist but warn the operator. This file NEVER leaves the
 * local machine; the eventual hosted product replaces this with wallet SIWE.
 */

export interface StoredCredentials {
  venue: string; // "ondo"
  env: VenueEnv;
  apiKeyId: string;
  apiSecret: string;
}

const CONFIG_PATH = resolve(
  process.env.CHARMONIUM_CONFIG ?? "./.charmonium/credentials.json",
);

interface EncryptedBlob {
  v: 1;
  encrypted: boolean;
  venue: string;
  env: VenueEnv;
  apiKeyId: string;
  // when encrypted:
  salt?: string;
  iv?: string;
  tag?: string;
  secret: string; // ciphertext (hex) or plaintext
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32);
}

export async function saveCredentials(creds: StoredCredentials): Promise<void> {
  const passphrase = process.env.CHARMONIUM_PASSPHRASE;
  let blob: EncryptedBlob;

  if (passphrase) {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = deriveKey(passphrase, salt);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const enc = Buffer.concat([
      cipher.update(creds.apiSecret, "utf8"),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    blob = {
      v: 1,
      encrypted: true,
      venue: creds.venue,
      env: creds.env,
      apiKeyId: creds.apiKeyId,
      salt: salt.toString("hex"),
      iv: iv.toString("hex"),
      tag: tag.toString("hex"),
      secret: enc.toString("hex"),
    };
  } else {
    blob = {
      v: 1,
      encrypted: false,
      venue: creds.venue,
      env: creds.env,
      apiKeyId: creds.apiKeyId,
      secret: creds.apiSecret,
    };
  }

  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  await writeFile(CONFIG_PATH, JSON.stringify(blob, null, 2), { mode: 0o600 });
}

export async function loadCredentials(): Promise<StoredCredentials | null> {
  if (!existsSync(CONFIG_PATH)) return null;
  const blob = JSON.parse(await readFile(CONFIG_PATH, "utf8")) as EncryptedBlob;

  if (!blob.encrypted) {
    return {
      venue: blob.venue,
      env: blob.env,
      apiKeyId: blob.apiKeyId,
      apiSecret: blob.secret,
    };
  }

  const passphrase = process.env.CHARMONIUM_PASSPHRASE;
  if (!passphrase) {
    throw new Error(
      "Credentials are encrypted but CHARMONIUM_PASSPHRASE is not set.",
    );
  }
  const salt = Buffer.from(blob.salt!, "hex");
  const iv = Buffer.from(blob.iv!, "hex");
  const tag = Buffer.from(blob.tag!, "hex");
  const key = deriveKey(passphrase, salt);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([
    decipher.update(Buffer.from(blob.secret, "hex")),
    decipher.final(),
  ]);
  return {
    venue: blob.venue,
    env: blob.env,
    apiKeyId: blob.apiKeyId,
    apiSecret: dec.toString("utf8"),
  };
}

export function toVenueCredentials(c: StoredCredentials): VenueCredentials {
  return { apiKeyId: c.apiKeyId, apiSecret: c.apiSecret };
}

export const configPath = CONFIG_PATH;
