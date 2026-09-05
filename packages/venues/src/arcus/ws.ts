import WebSocket from "ws";
import {
  deriveApiKey,
  nowNs,
  signScheme1,
  signScheme2,
} from "./signer.ts";
import type { ArcusCredentials } from "./types.ts";

export interface ArcusWsMessage {
  type?: string;
  channel?: string;
  id?: string | number;
  accountIndex?: number;
  contents?: unknown;
  method?: string;
  status?: number | string;
  result?: unknown;
  error?: { type?: string; message?: string; field?: string } | string;
  request?: unknown;
  [k: string]: unknown;
}

type MessageHandler = (msg: ArcusWsMessage) => void;
type StateHandler = (connected: boolean) => void;

export interface ArcusWsOptions {
  url: string;
  credentials?: ArcusCredentials;
  pingIntervalMs?: number;
  reconnectBaseMs?: number;
  maxReconnectMs?: number;
  wsImpl?: typeof WebSocket;
}

interface Subscription {
  channel: string;
  id?: string;
  extra?: Record<string, unknown>;
}

/**
 * Multiplexed Arcus WebSocket: channel subscribe + post/get RPC.
 * Account channels need no auth to subscribe; trading posts carry per-request signatures.
 */
export class ArcusWsClient {
  private ws?: WebSocket;
  private readonly subs = new Map<string, Subscription>();
  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly stateHandlers = new Set<StateHandler>();
  private readonly pending = new Map<
    number,
    { resolve: (m: ArcusWsMessage) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private nextId = 1;
  private pingTimer?: ReturnType<typeof setInterval>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempts = 0;
  private closedByUser = false;
  private readonly pingIntervalMs: number;
  private readonly reconnectBaseMs: number;
  private readonly maxReconnectMs: number;
  private readonly WS: typeof WebSocket;
  readonly apiKey?: string;

  constructor(private readonly opts: ArcusWsOptions) {
    this.pingIntervalMs = opts.pingIntervalMs ?? 20_000;
    this.reconnectBaseMs = opts.reconnectBaseMs ?? 500;
    this.maxReconnectMs = opts.maxReconnectMs ?? 15_000;
    this.WS = opts.wsImpl ?? WebSocket;
    if (opts.credentials) {
      this.apiKey =
        opts.credentials.apiKey ?? deriveApiKey(opts.credentials.signingKey);
    }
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
        for (const sub of this.subs.values()) this.sendSubscribe(sub);
        this.emitState(true);
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.on("message", (raw: WebSocket.RawData) => this.handleRaw(raw));

      ws.on("close", () => {
        this.stopPing();
        this.emitState(false);
        this.failPending(new Error("websocket closed"));
        if (!this.closedByUser) this.scheduleReconnect();
      });

      ws.on("error", (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    });
  }

  close(): void {
    this.closedByUser = true;
    this.stopPing();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.failPending(new Error("websocket closed by user"));
    this.ws?.close();
    this.ws = undefined;
  }

  subscribe(
    channel: string,
    id?: string,
    extra?: Record<string, unknown>,
  ): void {
    const key = this.subKey(channel, id, extra);
    const sub: Subscription = { channel, id, extra };
    this.subs.set(key, sub);
    if (this.isOpen()) this.sendSubscribe(sub);
  }

  unsubscribe(
    channel: string,
    id?: string,
    extra?: Record<string, unknown>,
  ): void {
    const key = this.subKey(channel, id, extra);
    this.subs.delete(key);
    if (this.isOpen()) {
      this.send({
        type: "unsubscribe",
        channel,
        ...(id !== undefined ? { id } : {}),
        ...extra,
      });
    }
  }

  isOpen(): boolean {
    return this.ws?.readyState === this.WS.OPEN;
  }

  /**
   * Signed post RPC (placeOrder / batchPlaceOrders / cancelOrder / …).
   * For Scheme 1 methods pass envelopeSignature = typed payload sig.
   * For Scheme 2 methods pass signature already computed over ts+action+body.
   */
  post(
    method: string,
    payload: Record<string, unknown>,
    opts: {
      signature: string;
      timestampNs: string;
      timeoutMs?: number;
    },
  ): Promise<ArcusWsMessage> {
    if (!this.apiKey) throw new Error("credentials required for post");
    const id = this.nextId++;
    const frame = {
      type: "post",
      id,
      request: {
        type: method,
        payload,
        apiKey: this.apiKey,
        timestamp: opts.timestampNs,
        signature: opts.signature,
      },
    };
    return this.rpc(id, frame, opts.timeoutMs ?? 15_000);
  }

  get(
    method: string,
    payload: Record<string, unknown>,
    timeoutMs = 10_000,
  ): Promise<ArcusWsMessage> {
    const id = this.nextId++;
    return this.rpc(
      id,
      { type: "get", id, request: { type: method, payload } },
      timeoutMs,
    );
  }

  /** Convenience: Scheme 1 post where signature covers canonicalPayload. */
  postScheme1(
    method: string,
    body: Record<string, unknown>,
    canonicalPayload: string,
    signingKey: string,
    timestampNs?: string,
  ): Promise<ArcusWsMessage> {
    const ts = timestampNs ?? extractCt(canonicalPayload);
    const signature = signScheme1(canonicalPayload, signingKey);
    return this.post(method, body, { signature, timestampNs: ts });
  }

  postScheme2(
    method: string,
    body: Record<string, unknown>,
    signingKey: string,
  ): Promise<ArcusWsMessage> {
    const ts = String(nowNs());
    const signature = signScheme2(ts, method, body, signingKey);
    return this.post(method, body, { signature, timestampNs: ts });
  }

  private rpc(
    id: number,
    frame: unknown,
    timeoutMs: number,
  ): Promise<ArcusWsMessage> {
    if (!this.isOpen()) return Promise.reject(new Error("websocket not open"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ws rpc timeout id=${id}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send(frame);
    });
  }

  private handleRaw(raw: WebSocket.RawData): void {
    let msg: ArcusWsMessage;
    try {
      msg = JSON.parse(raw.toString()) as ArcusWsMessage;
    } catch {
      return;
    }
    if (msg.id !== undefined && this.pending.has(Number(msg.id))) {
      const p = this.pending.get(Number(msg.id))!;
      this.pending.delete(Number(msg.id));
      clearTimeout(p.timer);
      p.resolve(msg);
    }
    for (const h of this.messageHandlers) h(msg);
  }

  private sendSubscribe(sub: Subscription): void {
    this.send({
      type: "subscribe",
      channel: sub.channel,
      ...(sub.id !== undefined ? { id: sub.id } : {}),
      ...sub.extra,
    });
  }

  private send(obj: unknown): void {
    if (this.isOpen()) this.ws!.send(JSON.stringify(obj));
  }

  private startPing(): void {
    this.stopPing();
    // Arcus has no documented ping op; rely on TCP / application traffic.
    // Keep a lightweight get serverTime heartbeat if needed later.
    this.pingTimer = setInterval(() => {
      /* no-op keepalive placeholder */
    }, this.pingIntervalMs);
    this.pingTimer.unref?.();
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
  }

  private scheduleReconnect(): void {
    const delay =
      Math.min(
        this.reconnectBaseMs * 2 ** this.reconnectAttempts,
        this.maxReconnectMs,
      ) +
      Math.random() * 250;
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

  private failPending(err: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }

  private subKey(
    channel: string,
    id?: string,
    extra?: Record<string, unknown>,
  ): string {
    return `${channel}:${id ?? ""}:${extra ? JSON.stringify(extra) : ""}`;
  }
}

function extractCt(payload: string): string {
  const m = /"ct":(\d+)/.exec(payload);
  if (!m) throw new Error("canonical payload missing ct");
  return m[1]!;
}
