export type { Venue, AccountBalance, VenueCredentials, VenueEnv } from "./venue.ts";
export { OndoVenue, type OndoVenueOptions } from "./ondo/ondo-venue.ts";
export { OndoRestClient, OndoApiError, ONDO_BASE_URLS, ONDO_WS_URLS } from "./ondo/rest.ts";
export { OndoWsClient } from "./ondo/ws.ts";
export {
  signRest,
  buildAuthHeaders,
  signWsLogin,
  signWsLoginReversed,
  ONDO_HEADERS,
  ONDO_HEADERS_ALT,
} from "./ondo/signer.ts";
export {
  ONDO_LEVERAGE_CAPS,
  ONDO_MAX_POSITION_USD,
  leverageCapFor,
} from "./ondo/markets.ts";
export {
  normalizeMarket,
  normalizePosition,
  normalizeFill,
  normalizeBook,
  feeToBps,
} from "./ondo/normalize.ts";
export {
  createVenue,
  listVenues,
  VENUE_CATALOG,
  publicOndoMarketProvider,
  publicOndoPriceSource,
  type VenueKind,
  type CreateVenueInput,
} from "./factory.ts";
export {
  PaperVenue,
  PAPER_FALLBACK_MARKETS,
  type PaperVenueOptions,
  type PaperPriceSource,
} from "./paper/paper-venue.ts";
export { BookSim, mulberry32, type BookSimOptions } from "./paper/book-sim.ts";
export {
  FillSim,
  type RestingOrder,
  type SimFill,
  type FillSimOptions,
} from "./paper/fill-sim.ts";
export { PaperAccount, type PaperFillInput } from "./paper/paper-account.ts";

export { PolymarketVenue } from "./polymarket/polymarket-venue.ts";
export { HyperliquidVenue } from "./hyperliquid/hyperliquid-venue.ts";
export { VariationalVenue } from "./variational/variational-venue.ts";

export { ArcusVenue, type ArcusVenueOptions } from "./arcus/arcus-venue.ts";
export { ArcusRestClient, ArcusApiError, ARCUS_BASE_URLS, ARCUS_WS_URLS } from "./arcus/rest.ts";
export { ArcusWsClient } from "./arcus/ws.ts";
export type { ArcusCredentials, ArcusNetwork } from "./arcus/types.ts";
export {
  deriveApiKey,
  buildPlacePayload,
  buildCancelPayload,
  signScheme1,
  signScheme2,
  toInt,
  TIF_ALO,
  canonicalJson,
} from "./arcus/signer.ts";
export {
  normalizeMarket as normalizeArcusMarket,
  feeBpsFromTiers,
} from "./arcus/normalize.ts";

export {
  createPairScout,
  ArcusPairScout,
  PaperPairScout,
  measureBookHealth,
  type PairScout,
  type PairScoutCollectOpts,
  type PairScoutCollectResult,
  type CreatePairScoutOpts,
} from "./scout/index.ts";
