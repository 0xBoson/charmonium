"use client";

import { useEffect } from "react";
import { api, openEventStream } from "./api";
import { useApp } from "./store";
import type { BotEvent } from "@charmonium/shared";

/**
 * Bootstraps read-only data (health, markets, account) and subscribes to the
 * server event stream, routing each frame into the store. Mount once at the app
 * root. Book subscriptions are opened separately by the dashboard for the
 * selected market.
 */
export function useLiveData() {
  const setHealth = useApp((s) => s.setHealth);
  const setStreamUp = useApp((s) => s.setStreamUp);
  const markConnectionLost = useApp((s) => s.markConnectionLost);
  const setMarkets = useApp((s) => s.setMarkets);
  const setAccount = useApp((s) => s.setAccount);
  const setOrders = useApp((s) => s.setOrders);
  const applyStream = useApp((s) => s.applyStream);
  const applyBotEvent = useApp((s) => s.applyBotEvent);

  useEffect(() => {
    let alive = true;

    // Initial fetches — markets are public; account may 409 until a key is set.
    api
      .health()
      .then((h) => alive && setHealth(h))
      .catch((err) => {
        console.warn("[useLiveData] Health check failed:", err);
        if (alive) {
          markConnectionLost(
            "API unreachable — /api/health failed. LIVE cleared; if the API process died mid-run, flatten any open venue position manually.",
          );
        }
      });

    api
      .markets()
      .then((m) => alive && setMarkets(m.markets))
      .catch((err) => console.warn("[useLiveData] Markets fetch failed:", err));

    void refreshAccount();
    void refreshOrders();

    async function refreshAccount() {
      try {
        const [b, p] = await Promise.all([api.balance(), api.positions()]);
        if (alive) setAccount(b.balance, p.positions);
      } catch {
        if (alive) setAccount(undefined, []);
      }
    }

    // Reconcile the resting-order view against the venue's own snapshot. The
    // stream keeps it fresh between polls; this catches missed frames.
    async function refreshOrders() {
      try {
        const { open } = await api.orders();
        if (alive) setOrders(open);
      } catch {
        if (alive) setOrders([]);
      }
    }

    // Poll health + account lightly; live changes arrive via the stream.
    // Health failure while UI thought bot was LIVE must clear sticky LIVE.
    const poll = setInterval(() => {
      api
        .health()
        .then((h) => alive && setHealth(h))
        .catch(() => {
          if (!alive) return;
          markConnectionLost(
            "API unreachable — /api/health failed. LIVE cleared; if the API process died mid-run, flatten any open venue position manually.",
          );
        });
      void refreshAccount();
      void refreshOrders();
    }, 10_000);

    const close = openEventStream(
      (msg) => {
        const m = msg as
          | { kind: "stream"; channel: string; data: unknown }
          | { kind: "bot"; event: BotEvent };
        if (m.kind === "stream") applyStream(m.channel, m.data);
        else if (m.kind === "bot") applyBotEvent(m.event);
      },
      (up) => alive && setStreamUp(up),
    );

    return () => {
      alive = false;
      clearInterval(poll);
      close();
    };
  }, [
    setHealth,
    setStreamUp,
    markConnectionLost,
    setMarkets,
    setAccount,
    setOrders,
    applyStream,
    applyBotEvent,
  ]);
}
