import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { z } from "zod";
import { estimate } from "@charmonium/core";
import { listVenues } from "@charmonium/venues";
import { EstimateInputSchema, OrderReqSchema, BotConfigSchema } from "@charmonium/shared";
import { EventHub } from "./hub.ts";
import { VenueSession } from "./session.ts";

export async function buildServer() {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  const hub = new EventHub();
  const session = new VenueSession(hub);
  await session.init().catch((e) => app.log.warn(`session init: ${e.message}`));

  // ---- health ----
  app.get("/api/health", async () => ({
    ok: true,
    connected: session.connected,
    kind: session.kind,
    env: session.env ?? null,
    botRunning: session.botRunning,
    botConfig: session.runningConfig ?? null,
    clients: hub.clientCount,
  }));

  // ---- venue catalog (for UI picker) ----
  app.get("/api/venues", async () => ({ venues: listVenues() }));

  // ---- credentials (paste trade-scoped API key) ----
  const CredsBody = z.object({
    apiKeyId: z.string().min(1),
    apiSecret: z.string().min(1),
    env: z.enum(["sandbox", "production"]).default("sandbox"),
  });
  app.post("/api/credentials", async (req, reply) => {
    const body = CredsBody.parse(req.body);
    await session.setCredentials(body);
    return { ok: true, connected: session.connected, env: body.env };
  });

  // ---- connect paper simulator (no key) ----
  const PaperBody = z
    .object({
      seed: z.number().int().optional(),
      volBps: z.number().positive().optional(),
      capital: z.number().positive().optional(),
      tickMs: z.number().int().min(0).optional(),
    })
    .optional();
  app.post("/api/session/paper", async (req, reply) => {
    try {
      const opts = PaperBody.parse(req.body ?? {});
      await session.connectPaper(opts);
      return { ok: true, connected: session.connected, kind: session.kind };
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });

  // ---- bot lifecycle ----
  const StartBody = z.object({ config: BotConfigSchema });
  app.post("/api/bot/start", async (req, reply) => {
    try {
      const { config } = StartBody.parse(req.body);
      await session.startBot(config);
      return { ok: true, botRunning: session.botRunning };
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });

  app.post("/api/bot/stop", async (_req, reply) => {
    try {
      const result = await session.stopBot();
      return { ok: true, ...result };
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });

  // ---- markets (public) ----
  app.get("/api/markets", async () => {
    const markets = await session.getMarkets();
    return { markets };
  });

  // ---- account (auth required) ----
  app.get("/api/positions", async (_req, reply) => {
    try {
      return { positions: await session.getPositions() };
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });

  app.get("/api/balance", async (_req, reply) => {
    try {
      return { balance: await session.getBalance() };
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });

  // ---- volume/CPM estimate (pure, no venue needed) ----
  app.post("/api/estimate", async (req) => {
    const input = EstimateInputSchema.parse(req.body);
    return estimate(input);
  });

  // ---- book watch control ----
  const WatchBody = z.object({ market: z.string() });
  app.post("/api/watch", async (req, reply) => {
    const { market } = WatchBody.parse(req.body);
    try {
      session.watchBook(market);
      return { ok: true, market };
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });
  app.post("/api/unwatch", async (req) => {
    const { market } = WatchBody.parse(req.body);
    session.unwatchBook(market);
    return { ok: true };
  });

  // ---- open orders (auth required) ----
  app.get("/api/orders", async (_req, reply) => {
    try {
      return {
        open: await session.getOpenOrders(),
        tracked: session.trackedOrders(),
      };
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });

  // ---- place orders (postOnly forced server-side) ----
  const PlaceBody = z.object({ orders: z.array(OrderReqSchema).min(1).max(40) });
  app.post("/api/orders", async (req, reply) => {
    try {
      const { orders } = PlaceBody.parse(req.body);
      const acks = await session.placeOrders(orders);
      return { acks };
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });

  // ---- cancel specific orders ----
  const CancelBody = z.object({ orderIds: z.array(z.string()).min(1) });
  app.post("/api/orders/cancel", async (req, reply) => {
    try {
      const { orderIds } = CancelBody.parse(req.body);
      await session.cancelOrders(orderIds);
      return { ok: true };
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });

  // ---- KILL SWITCH ----
  app.post("/api/kill", async (_req, reply) => {
    try {
      const result = await session.killAll();
      if (!result.verified) reply.code(202); // sent, not confirmed flat
      return result;
    } catch (e) {
      reply.code(409);
      return { error: (e as Error).message };
    }
  });

  // ---- GUI event stream ----
  app.register(async (scoped) => {
    scoped.get("/ws", { websocket: true }, (socket) => {
      const remove = hub.addClient({ send: (d) => socket.send(d) });
      socket.on("close", remove);
      socket.on("error", remove);
    });
  });

  return { app, session, hub };
}
