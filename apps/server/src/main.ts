import { buildServer } from "./app.ts";

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";

const { app, session } = await buildServer();

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received — shutting down`);
  try {
    // Best-effort: stop the bot and cancel resting orders before exit.
    if (session.botRunning) await session.stopBot("shutdown").catch(() => {});
    else if (session.connected) await session.killAll().catch(() => {});
    await session.disconnect();
    await app.close();
  } finally {
    process.exit(0);
  }
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

app
  .listen({ port: PORT, host: HOST })
  .then(() => app.log.info(`Charmonium server on http://${HOST}:${PORT}`))
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
