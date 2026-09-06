import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { BotConfig, RunEndReason, RunRecord } from "@charmonium/shared";

/**
 * Persist every bot run under .charmonium/runs.jsonl (one JSON object per line).
 * Newest-first reads rebuild from the append-only log.
 */

function runsFile(): string {
  return resolve(process.env.CHARMONIUM_RUNS ?? "./.charmonium/runs.jsonl");
}

export function runsPath(): string {
  return runsFile();
}

export function newRunId(): string {
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function appendRunStart(input: {
  id: string;
  startedAt: number;
  config: BotConfig;
  venue: string;
}): Promise<RunRecord> {
  const record: RunRecord = {
    id: input.id,
    startedAt: input.startedAt,
    venue: input.venue,
    market: input.config.market,
    mode: input.config.mode,
    bias: input.config.bias,
    capital: input.config.capital,
    leverage: input.config.leverage,
    config: input.config,
  };
  await appendLine(record);
  return record;
}

export async function finalizeRun(
  id: string,
  patch: {
    endedAt: number;
    reason: RunEndReason;
    volume?: number;
    fees?: number;
    realizedPnl?: number;
    unrealizedPnlAtEnd?: number;
    totalPnl?: number;
    flatAtEnd?: boolean;
    feeCPM?: number;
    allInCPM?: number;
    makerFraction?: number;
    durationSec?: number;
    maxInventoryPct?: number;
  },
): Promise<RunRecord | null> {
  const all = await listRuns();
  const idx = all.findIndex((r) => r.id === id);
  if (idx < 0) return null;
  const updated: RunRecord = { ...all[idx]!, ...patch };
  all[idx] = updated;
  await rewriteAll(all);
  return updated;
}

export async function listRuns(): Promise<RunRecord[]> {
  if (!existsSync(runsFile())) return [];
  const raw = await readFile(runsFile(), "utf8");
  const out: RunRecord[] = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t) as RunRecord);
    } catch {
      /* skip corrupt line */
    }
  }
  // Newest first
  out.sort((a, b) => b.startedAt - a.startedAt);
  // Deduplicate by id (keep newest write / last occurrence in file after rewrite)
  const seen = new Set<string>();
  const dedup: RunRecord[] = [];
  for (const r of out) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    dedup.push(r);
  }
  return dedup;
}

export async function getRun(id: string): Promise<RunRecord | null> {
  const all = await listRuns();
  return all.find((r) => r.id === id) ?? null;
}

export async function deleteRun(id: string): Promise<boolean> {
  const all = await listRuns();
  const next = all.filter((r) => r.id !== id);
  if (next.length === all.length) return false;
  await rewriteAll(next);
  return true;
}

async function appendLine(record: RunRecord): Promise<void> {
  await mkdir(dirname(runsFile()), { recursive: true });
  await writeFile(runsFile(), `${JSON.stringify(record)}\n`, {
    flag: "a",
    mode: 0o600,
  });
}

async function rewriteAll(records: RunRecord[]): Promise<void> {
  await mkdir(dirname(runsFile()), { recursive: true });
  // Persist oldest-first so append semantics stay chronological; listRuns sorts.
  const chronological = [...records].sort((a, b) => a.startedAt - b.startedAt);
  const body = chronological.map((r) => JSON.stringify(r)).join("\n");
  await writeFile(runsFile(), body ? `${body}\n` : "", { mode: 0o600 });
}

/** Map engine stop reason string → RunEndReason. */
export function classifyEndReason(reason: string): RunEndReason {
  const r = reason.toLowerCase();
  if (r.includes("risk") || r.includes("stop-loss") || r.includes("stop loss")) {
    return "risk-halt";
  }
  if (r.includes("kill")) return "kill";
  if (
    r.includes("disconnect") ||
    r.includes("stream lost") ||
    r.includes("venue stream")
  ) {
    return "disconnect";
  }
  if (r.includes("operator") || r.includes("user") || r.includes("stop")) {
    return "user_stop";
  }
  if (r.includes("error")) return "error";
  return "other";
}
