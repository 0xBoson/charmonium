import type { BotEvent } from "@charmonium/shared";

type Client = { send: (data: string) => void };

/**
 * Fan-out hub: server pushes BotEvents + venue stream updates to every connected
 * GUI websocket. Decouples the engine/venue from transport. Also retains a small
 * ring buffer so a freshly-connected GUI can catch up on recent activity.
 */
export class EventHub {
  private readonly clients = new Set<Client>();
  private readonly recent: unknown[] = [];
  private readonly maxRecent = 200;

  addClient(c: Client): () => void {
    this.clients.add(c);
    // Replay recent non-transient events to the new client.
    for (const evt of this.recent) {
      try {
        c.send(JSON.stringify(evt));
      } catch {
        /* ignore */
      }
    }
    return () => this.clients.delete(c);
  }

  /** Broadcast a typed engine event. */
  emit(event: BotEvent): void {
    this.broadcast({ kind: "bot", event });
  }

  /** Broadcast a raw venue stream update (book/fill/position) tagged by channel. */
  emitStream(channel: string, data: unknown): void {
    this.broadcast({ kind: "stream", channel, data });
  }

  private broadcast(msg: unknown): void {
    // High-frequency book depth updates are transient and shouldn't fill the replay buffer.
    const isBookStream =
      typeof msg === "object" &&
      msg !== null &&
      (msg as { kind?: string; channel?: string }).kind === "stream" &&
      (msg as { channel?: string }).channel === "book";

    if (!isBookStream) {
      this.recent.push(msg);
      if (this.recent.length > this.maxRecent) this.recent.shift();
    }

    const payload = JSON.stringify(msg);
    for (const c of this.clients) {
      try {
        c.send(payload);
      } catch {
        this.clients.delete(c);
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }
}
