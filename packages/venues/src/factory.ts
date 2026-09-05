import type { Market, VenueDescriptor } from "@charmonium/shared";
import type { Venue, VenueCredentials, VenueEnv } from "./venue.ts";
import { OndoVenue } from "./ondo/ondo-venue.ts";
import { OndoRestClient } from "./ondo/rest.ts";
import {
  normalizeMarket,
  type RawContract,
  type RawTradingPair,
} from "./ondo/normalize.ts";
import {
  PaperVenue,
  type PaperVenueOptions,
  type PaperPriceSource,
} from "./paper/paper-venue.ts";
import { PolymarketVenue } from "./polymarket/polymarket-venue.ts";
import { HyperliquidVenue } from "./hyperliquid/hyperliquid-venue.ts";
import { VariationalVenue } from "./variational/variational-venue.ts";
import { ArcusVenue } from "./arcus/arcus-venue.ts";
import type { ArcusNetwork } from "./arcus/types.ts";

export type VenueKind =
  | "paper"
  | "ondo-sandbox"
  | "ondo-production"
  | "arcus-mainnet"
  | "arcus-testnet"
  | "polymarket"
  | "hyperliquid"
  | "variational";

export interface CreateVenueInput {
  kind: VenueKind;
  credentials?: VenueCredentials;
  paper?: PaperVenueOptions;
}

/** Catalog for the UI venue picker — every adapter must appear here. */
export const VENUE_CATALOG: VenueDescriptor[] = [
  {
    kind: "paper",
    label: "Paper (simulator)",
    auth: "none",
    supported: true,
    live: false,
    note: "Local book + fill sim; no keys required",
  },
  {
    kind: "ondo-sandbox",
    label: "Ondo Sandbox",
    auth: "apiKey",
    supported: true,
    live: true,
    note: "Requires trade-scoped API key",
  },
  {
    kind: "ondo-production",
    label: "Ondo Production",
    auth: "apiKey",
    supported: true,
    live: true,
    note: "Live funds — use with care",
  },
  {
    kind: "arcus-mainnet",
    label: "Arcus Mainnet",
    auth: "apiKey",
    supported: true,
    live: true,
    note: "Paste Signing Key + wallet address — live funds",
  },
  {
    kind: "arcus-testnet",
    label: "Arcus Testnet",
    auth: "apiKey",
    supported: true,
    live: true,
    note: "Testnet — fund via Arcus Testnet Deposit",
  },
  {
    kind: "polymarket",
    label: "Polymarket Perps",
    auth: "apiKey",
    supported: true,
    live: false,
    note: "UNVERIFIED — connect throws until keys + live auth wired",
  },
  {
    kind: "hyperliquid",
    label: "Hyperliquid",
    auth: "wallet",
    supported: false,
    live: false,
    note: "Stub — not yet supported",
  },
  {
    kind: "variational",
    label: "Variational",
    auth: "apiKey",
    supported: false,
    live: false,
    note: "Stub — not yet supported",
  },
];

export function listVenues(): VenueDescriptor[] {
  return VENUE_CATALOG;
}

const ENV_FOR: Record<"ondo-sandbox" | "ondo-production", VenueEnv> = {
  "ondo-sandbox": "sandbox",
  "ondo-production": "production",
};

export function createVenue(input: CreateVenueInput): Venue {
  switch (input.kind) {
    case "paper": {
      const priceSource =
        input.paper?.priceSource ??
        (input.paper?.bookSource === "real"
          ? publicOndoPriceSource("sandbox")
          : undefined);
      return new PaperVenue({
        marketProvider:
          input.paper?.marketProvider ?? publicOndoMarketProvider("sandbox"),
        ...input.paper,
        priceSource,
      });
    }
    case "ondo-sandbox":
    case "ondo-production": {
      if (!input.credentials) {
        throw new Error(`createVenue: credentials required for ${input.kind}`);
      }
      return new OndoVenue({
        env: ENV_FOR[input.kind],
        credentials: input.credentials,
      });
    }
    case "arcus-mainnet":
    case "arcus-testnet": {
      if (!input.credentials?.signingKey || !input.credentials?.address) {
        throw new Error(
          `createVenue: Arcus requires signingKey + address for ${input.kind}`,
        );
      }
      const network: ArcusNetwork =
        input.kind === "arcus-mainnet" ? "mainnet" : "testnet";
      return new ArcusVenue({
        network,
        credentials: {
          signingKey: input.credentials.signingKey,
          address: input.credentials.address,
          accountIndex: input.credentials.accountIndex ?? 0,
          apiKey: input.credentials.apiKey || input.credentials.apiKeyId || undefined,
        },
      });
    }
    case "polymarket":
      return new PolymarketVenue();
    case "hyperliquid":
      return new HyperliquidVenue();
    case "variational":
      return new VariationalVenue();
    default: {
      const _exhaustive: never = input.kind;
      throw new Error(`unknown venue kind: ${_exhaustive}`);
    }
  }
}

export function publicOndoMarketProvider(env: VenueEnv): () => Promise<Market[]> {
  return async () => {
    const rest = new OndoRestClient({ env });
    const [markets, contracts] = await Promise.all([
      rest.get<{ perps?: { tradingPairs?: RawTradingPair[] } }>("/v1/markets"),
      rest.get<RawContract[]>("/v1/perps/contracts").catch(() => [] as RawContract[]),
    ]);
    const byMarket = new Map(contracts.map((c) => [c.market, c]));
    const pairs = markets.perps?.tradingPairs ?? [];
    return pairs.map((p) => normalizeMarket(p, byMarket.get(p.market)));
  };
}

export function publicOndoPriceSource(
  env: VenueEnv,
  pollMs = 2_000,
): PaperPriceSource {
  const rest = new OndoRestClient({ env });
  const mids = new Map<string, number>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const poll = async () => {
    try {
      const contracts = await rest.get<RawContract[]>("/v1/perps/contracts");
      for (const c of contracts) {
        const bid = c.bid ? Number(c.bid) : undefined;
        const ask = c.ask ? Number(c.ask) : undefined;
        const mid = bid && ask ? (bid + ask) / 2 : (bid ?? ask);
        if (mid && mid > 0) mids.set(c.market, mid);
      }
    } catch {
      /* keep cache */
    }
  };

  return {
    async start() {
      await poll();
      timer = setInterval(() => void poll(), pollMs);
      timer.unref?.();
    },
    mid: (market) => mids.get(market),
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
