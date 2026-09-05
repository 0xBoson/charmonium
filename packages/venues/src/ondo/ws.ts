import WebSocket from "ws";
import { signWsLogin } from "./signer.ts";
import type { VenueCredentials } from "../venue.ts";

/** Server -> client frame. */
export interface OndoWsMessage {
  type: string; // "pong" | "loggedIn" | "subscribed" | "unsubscribed" | "update" | "error"
  channel?: string;
  code?: number;
  msg?: string;
  data?: unknown;
}

type MessageHandler = (msg: OndoWsMessage) => void;
type StateHandler = (connected: boolean) => void;

export interface OndoWsOptions {
  url: string;
  credentials?: VenueCredentials;
  /** ping interval ms; server idle timeout is 180s, so default well under. */
  pingIntervalMs?: number;
  /** base reconnect backoff ms. */
  reconnectBaseMs?: number;
  maxReconnectMs?: number;
  wsImpl?: typeof WebSocket;
}

interface Subscription {
  channel: string;
  args?: Record<string, unknown>;
}

/**
 * Resilient WS client for Ondo Perps.
 *
 * Responsibilities:
 *  - connect + (optional) login for private channels
 *  - auto-reconnect with exponential backoff + jitter
 *  - re-login and re-subscribe every channel on reconnect (state survives drops)
 *  - heartbeat ping loop
 *  - Dead Man's Switch (cancelAllOrdersAfterPerps): arm once, keep alive via ping
 *
 * It does NOT parse channel payloads — callers register a message handler and
 * demux by `channel`. This keeps the socket layer dumb and testable.
 */
export class OndoWsClient {
  private ws?: WebSocket;
  private readonly subs = new Map<string, Subscription>();
  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly stateHandlers = new Set<StateHandler>();
  private pingTimer?: ReturnType<typeof setInterval>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempts = 0;
  private loggedIn = false;
  private closedByUser = false;
  private deadMansSwitchSec?: number;

  private readonly pingIntervalMs: number;
  private readonly reconnectBaseMs: number;
  private readonly maxReconnectMs: number;
  private readonly WS: typeof WebSocket;

  constructor(private readonly opts: OndoWsOptions) {
    this.pingIntervalMs = opts.pingIntervalMs ?? 20_000;
    this.reconnectBaseMs = opts.reconnectBaseMs ?? 500;
    this.maxReconnectMs = opts.maxReconnectMs ?? 15_000;
    this.WS = opts.wsImpl ?? WebSocket;
  }

  onMessage(h: MessageHandler): () => void {
    this.messageHandlers.add(h);
    return () => this.messageHandlers.delete(h);
  }

  onStateChange(h: StateHandler): () => void {
    this.stateHandlers.add(h);
    return () => this.stateHandlers.delete(h);
  }

  connect(): Promise<void> {
    this.closedByUser = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new this.WS(this.opts.url);
      this.ws = ws;

      ws.on("open", () => {
        this.reconnectAttempts = 0;
        this.startPing();
        if (this.opts.credentials) this.login();
        // Re-subscribe everything we had before the drop.
        for (const sub of this.subs.values()) this.sendSubscribe(sub);
        if (this.deadMansSwitchSec !== undefined) this.sendDeadMansSwitch(this.deadMansSwitchSec);
        this.emitState(true);
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.on("message", (raw: WebSocket.RawData) => this.handleRaw(raw));

      ws.on("close", () => {
        this.loggedIn = false;
        this.stopPing();
        this.emitState(false);
        if (!this.closedByUser) this.scheduleReconnect();
      });

      ws.on("error", (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
        // otherwise the close handler drives reconnect
      });
    });
  }

  close(): void {
    this.closedByUser = true;
    this.stopPing();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = undefined;
  }

  subscribe(channel: string, args?: Record<string, unknown>): void {
    const key = this.subKey(channel, args);
    const sub: Subscription = { channel, args };
    this.subs.set(key, sub);
    if (this.isOpen()) this.sendSubscribe(sub);
  }

  unsubscribe(channel: string, args?: Record<string, unknown>): void {
    const key = this.subKey(channel, args);
    this.subs.delete(key);
    if (this.isOpen()) this.send({ op: "unsubscribe", channel, args });
  }

  /** Arm the venue-side Dead Man's Switch. Persisted across reconnects. */
  armDeadMansSwitch(timeoutSec: number): void {
    this.deadMansSwitchSec = timeoutSec;
    if (this.isOpen()) this.sendDeadMansSwitch(timeoutSec);
  }

  disarmDeadMansSwitch(): void {
    this.deadMansSwitchSec = undefined;
    // timeout 0 disables per docs convention; harmless if unsupported.
    if (this.isOpen()) this.sendDeadMansSwitch(0);
  }

  isOpen(): boolean {
    return this.ws?.readyState === this.WS.OPEN;
  }

  // ---- internals ----

  private handleRaw(raw: WebSocket.RawData): void {
    let msg: OndoWsMessage;
    try {
      msg = JSON.parse(raw.toString()) as OndoWsMessage;
    } catch {
      return; // ignore malformed frames
    }
    if (msg.type === "loggedIn") this.loggedIn = true;
    for (const h of this.messageHandlers) h(msg);
  }

  private login(): void {
    const creds = this.opts.credentials;
    if (!creds) return;
    const { sign, time } = signWsLogin(creds.apiSecret);
    this.send({ op: "login", args: { key: creds.apiKeyId, time, sign } });
  }

  private sendSubscribe(sub: Subscription): void {
    this.send({ op: "subscribe", channel: sub.channel, args: sub.args });
  }

  private sendDeadMansSwitch(timeoutSec: number): void {
    this.send({
      op: "subscribe",
      channel: "cancelAllOrdersAfterPerps",
      args: { timeout_seconds: timeoutSec },
    });
  }

  private send(obj: unknown): void {
    if (this.isOpen()) this.ws!.send(JSON.stringify(obj));
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => this.send({ op: "ping" }), this.pingIntervalMs);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
  }

  private scheduleReconnect(): void {
    const delay = Math.min(
      this.reconnectBaseMs * 2 ** this.reconnectAttempts,
      this.maxReconnectMs,
    ) + Math.random() * 250;
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.connect().catch(() => {
        /* close handler reschedules */
      });
    }, delay);
  }

  private emitState(connected: boolean): void {
    for (const h of this.stateHandlers) h(connected);
  }

  private subKey(channel: string, args?: Record<string, unknown>): string {
    return args ? `${channel}:${JSON.stringify(args)}` : channel;
  }
}
