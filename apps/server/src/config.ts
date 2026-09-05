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
  venue: string; // "ondo" | "arcus-mainnet" | "arcus-testnet" | ...
  env?: VenueEnv; // Ondo only
  apiKeyId?: string;
  apiSecret?: string;
  /** Arcus API Signing Key (Ed25519 private hex). */
  signingKey?: string;
  /** Arcus wallet address. */
  address?: string;
  accountIndex?: number;
  /** Arcus public apiKey (derived or pasted). */
  apiKey?: string;
}

const CONFIG_PATH = resolve(
  process.env.CHARMONIUM_CONFIG ?? "./.charmonium/credentials.json",
);

interface EncryptedBlob {
  v: 1;
  encrypted: boolean;
  venue: string;
  env?: VenueEnv;
  apiKeyId?: string;
  address?: string;
  accountIndex?: number;
  apiKey?: string;
  // when encrypted:
  salt?: string;
  iv?: string;
  tag?: string;
  secret: string; // ciphertext (hex) or plaintext — Ondo apiSecret or Arcus signingKey
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32);
}

export async function saveCredentials(creds: StoredCredentials): Promise<void> {
  const passphrase = process.env.CHARMONIUM_PASSPHRASE;
  const secretPlain = creds.signingKey ?? creds.apiSecret ?? "";
  let blob: EncryptedBlob;

  if (passphrase) {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = deriveKey(passphrase, salt);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const enc = Buffer.concat([
      cipher.update(secretPlain, "utf8"),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    blob = {
      v: 1,
      encrypted: true,
      venue: creds.venue,
      env: creds.env,
      apiKeyId: creds.apiKeyId,
      address: creds.address,
      accountIndex: creds.accountIndex,
      apiKey: creds.apiKey,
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
      address: creds.address,
      accountIndex: creds.accountIndex,
      apiKey: creds.apiKey,
      secret: secretPlain,
    };
  }

  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  await writeFile(CONFIG_PATH, JSON.stringify(blob, null, 2), { mode: 0o600 });
}

export async function loadCredentials(): Promise<StoredCredentials | null> {
  if (!existsSync(CONFIG_PATH)) return null;
  const blob = JSON.parse(await readFile(CONFIG_PATH, "utf8")) as EncryptedBlob;

  let secret: string;
  if (!blob.encrypted) {
    secret = blob.secret;
  } else {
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
    secret = dec.toString("utf8");
  }

  const isArcus = blob.venue.startsWith("arcus");
  return {
    venue: blob.venue,
    env: blob.env,
    apiKeyId: blob.apiKeyId,
    apiSecret: isArcus ? undefined : secret,
    signingKey: isArcus ? secret : undefined,
    address: blob.address,
    accountIndex: blob.accountIndex,
    apiKey: blob.apiKey,
  };
}

export function toVenueCredentials(c: StoredCredentials): VenueCredentials {
  return {
    apiKeyId: c.apiKeyId ?? c.apiKey ?? "",
    apiSecret: c.apiSecret ?? "",
    signingKey: c.signingKey,
    address: c.address,
    accountIndex: c.accountIndex,
    apiKey: c.apiKey,
  };
}

export const configPath = CONFIG_PATH;
