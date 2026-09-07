import type { PairScout } from "./types.ts";
import { ArcusPairScout } from "./arcus-scout.ts";
import { PaperPairScout } from "./paper-scout.ts";
import type { ArcusNetwork } from "../arcus/types.ts";

export type { PairScout, PairScoutCollectOpts, PairScoutCollectResult } from "./types.ts";
export { ArcusPairScout } from "./arcus-scout.ts";
export { PaperPairScout } from "./paper-scout.ts";
export {
  measureBookHealth,
  adverseJumpFromTrades,
  atrFractionFromCandles,
} from "./bookMetrics.ts";

export interface CreatePairScoutOpts {
  /** Prefer full kind e.g. arcus-mainnet; bare "arcus" falls back to network. */
  kind?: string | null;
  network?: ArcusNetwork | "mainnet" | "testnet" | null;
}

/** Factory: pick scout adapter from session venue kind / network. */
export function createPairScout(
  kindOrOpts?: string | null | CreatePairScoutOpts,
): PairScout {
  const opts: CreatePairScoutOpts =
    typeof kindOrOpts === "object" && kindOrOpts !== null
      ? kindOrOpts
      : { kind: kindOrOpts };
  const k = (opts.kind ?? "paper").toLowerCase();
  const net = (opts.network ?? "").toLowerCase();

  if (k === "arcus-testnet" || (k.includes("arcus") && (k.includes("test") || net === "testnet"))) {
    return new ArcusPairScout("testnet");
  }
  if (k === "arcus-mainnet" || k === "arcus" || k === "arcus-production" || k.includes("arcus")) {
    return new ArcusPairScout(net === "testnet" ? "testnet" : "mainnet");
  }
  return new PaperPairScout();
}
