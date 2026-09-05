export type ArcusNetwork = "mainnet" | "testnet";

export interface ArcusCredentials {
  /** Ed25519 private seed hex (32 bytes / 64 hex) — "API Signing Key" from Arcus. */
  signingKey: string;
  /** Master wallet address 0x… */
  address: string;
  /** Subaccount index (default 0). */
  accountIndex?: number;
  /**
   * Optional pasted public API Key (64 hex). If provided, must match the
   * public key derived from signingKey.
   */
  apiKey?: string;
}
