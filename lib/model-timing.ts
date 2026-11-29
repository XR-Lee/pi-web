// Per-call model latency (TTFT, decode speed), measured locally like DeepSeek Harness's
// session-stats fold. Pi records no stream timing, so pi-web appends it as a custom entry.
// Observed latency: it includes the awaited extension handlers that run before pi-web's listener.
import type { SessionEntry } from "./types";

export const MODEL_TIMING_TYPE = "pi-web:model-timing";

/** One LLM call: `at` is the assistant `message.timestamp` (set by pi-ai before the request). */
export interface TimingCall {
  at: number;
  /** request start → first non-empty token delta (thinking included), ms. */
  ttft: number;
  /** first token → message end, ms. */
  gen: number;
}

export interface ModelTiming {
  /** Calls with a recorded first token. */
  calls: number;
  ttftMs: number;
  /** Summed decode time over calls whose output tokens are known. */
  genMs: number;
  genTokens: number;
}

export const emptyModelTiming = (): ModelTiming => ({ calls: 0, ttftMs: 0, genMs: 0, genTokens: 0 });

/** Shorter decodes arrived in one burst (unstreamed tool args, hidden reasoning, buffering): no measurable speed. */
export const MIN_DECODE_MS = 300;

/** Every call counts toward TTFT; only measurable decodes with known output count toward speed. */
function addCall(timing: ModelTiming, call: TimingCall, output: number | undefined): void {
  timing.calls += 1;
  timing.ttftMs += call.ttft;
  if (output !== undefined && call.gen >= MIN_DECODE_MS) {
    timing.genMs += call.gen;
    timing.genTokens += output;
  }
}

/** Display strings shared by the composer readout and the session panel. */
/** Display parts; `text` is "TTFT · TPS", e.g. "2.0s · 41 tok/s". Null without recorded calls. */
export function formatModelTiming(timing: ModelTiming | null | undefined): { ttft: string; tps: string | null; text: string } | null {
  if (!timing || timing.calls === 0) return null;
  const ttft = `${(timing.ttftMs / timing.calls / 1000).toFixed(1)}s`;
  const tps = timing.genMs > 0 ? `${Math.round(timing.genTokens / (timing.genMs / 1000))} tok/s` : null;
  return { ttft, tps, text: tps ? `${ttft} · ${tps}` : ttft };
}

interface TimingEvent {
  type: string;
  message?: unknown;
  assistantMessageEvent?: unknown;
}

function isTokenDelta(update: unknown): boolean {
  if (typeof update !== "object" || update === null) return false;
  const { type, delta } = update as { type?: unknown; delta?: unknown };
  if (type === "toolcall_start") return true;
  return (type === "text_delta" || type === "thinking_delta" || type === "toolcall_delta")
    && typeof delta === "string" && delta !== "";
}

/** Collects calls from AgentSession events; `flush()` persists them in one entry per run. */
export class TimingRecorder {
  private firstTokenAt: number | null = null;
  private pending: TimingCall[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  observe(event: TimingEvent): void {
    const role = (event.message as { role?: unknown } | undefined)?.role;
    if (event.type === "message_start" && role === "assistant") {
      this.firstTokenAt = null;
    } else if (event.type === "message_update") {
      if (this.firstTokenAt === null && isTokenDelta(event.assistantMessageEvent)) this.firstTokenAt = this.now();
    } else if (event.type === "message_end" && role === "assistant") {
      const { timestamp, stopReason } = event.message as { timestamp?: unknown; stopReason?: unknown };
      const first = this.firstTokenAt;
      this.firstTokenAt = null;
      // Like dsh, a cancelled or failed call stays uncounted.
      if (first === null || typeof timestamp !== "number" || stopReason === "error" || stopReason === "aborted") return;
      this.pending.push({ at: timestamp, ttft: Math.max(0, first - timestamp), gen: Math.max(0, this.now() - first) });
    }
  }

  /** Called at `turn_end` (and `agent_end`), so the entry never lands between a tool call and its result. */
  flush(sessionManager: { appendCustomEntry(customType: string, data?: unknown): string }): void {
    if (this.pending.length === 0) return;
    const calls = this.pending;
    this.pending = [];
    sessionManager.appendCustomEntry(MODEL_TIMING_TYPE, { v: 1, calls });
  }
}

function isTimingCall(value: unknown): value is TimingCall {
  const call = value as TimingCall;
  return typeof call === "object" && call !== null
    && [call.at, call.ttft, call.gen].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0);
}

/** The valid calls of one `pi-web:model-timing` entry's data. */
export function parseTimingCalls(data: unknown): TimingCall[] {
  const { v, calls } = (data ?? {}) as { v?: unknown; calls?: unknown };
  return v === 1 && Array.isArray(calls) ? calls.filter(isTimingCall) : [];
}

/** Recorded calls keyed by their assistant `message.timestamp`. */
export function timingCallsByAt(entries: readonly SessionEntry[]): Map<number, TimingCall> {
  const calls = new Map<number, TimingCall>();
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== MODEL_TIMING_TYPE) continue;
    for (const call of parseTimingCalls(entry.data)) calls.set(call.at, call);
  }
  return calls;
}

function outputTokens(message: { usage?: { output?: unknown; billed?: { output?: unknown }; carried?: unknown } }): number | undefined {
  if (message.usage?.carried === true) return undefined;
  const output = message.usage?.billed?.output ?? message.usage?.output;
  return typeof output === "number" && Number.isFinite(output) && output > 0 ? output : undefined;
}

/** True for an intermediate antigravity toolUse step whose turn usage settles on the closing message. */
export function isDeferredToolStep(message: {
  provider?: unknown;
  stopReason?: unknown;
  usage?: {
    input?: unknown;
    output?: unknown;
    cacheRead?: unknown;
    cacheWrite?: unknown;
    totalTokens?: unknown;
    billed?: { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown };
    cost?: { total?: unknown };
  };
}): boolean {
  if (message.provider !== "antigravity" || message.stopReason !== "toolUse") return false;
  const u = message.usage;
  if (!u) return false;
  const b = u.billed;
  return !(u.input || u.output || u.cacheRead || u.cacheWrite || u.totalTokens
    || u.cost?.total || b?.input || b?.output || b?.cacheRead || b?.cacheWrite);
}

/** Whole-file fold; output tokens come from the matching assistant message's usage. */
export function foldModelTiming(entries: readonly SessionEntry[]): ModelTiming {
  const callsByAt = timingCallsByAt(entries);
  const outputByTimestamp = new Map<number, number>();
  const genExtraByAt = new Map<number, number>();
  const pendingById = new Map<string, { modelKey: string; gen: number }>();
  let linearPending: { modelKey: string; gen: number } | undefined;
  for (const entry of entries) {
    const id = "id" in entry && typeof entry.id === "string" ? entry.id : undefined;
    const hasParent = "parentId" in entry;
    const parentId = hasParent && typeof entry.parentId === "string" ? entry.parentId : null;
    const inherited = hasParent ? (parentId ? pendingById.get(parentId) : undefined) : linearPending;
    if (entry.type !== "message" || (entry.message.role !== "user" && entry.message.role !== "assistant")) {
      if (id && inherited) pendingById.set(id, inherited);
      if (!hasParent) linearPending = inherited;
      continue;
    }
    if (entry.message.role === "user") {
      if (!hasParent) linearPending = undefined;
      continue;
    }
    const modelKey = `${entry.message.provider ?? ""}\0${entry.message.model ?? ""}`;
    const pendingGen = inherited?.modelKey === modelKey ? inherited.gen : 0;
    const ts = entry.message.timestamp;
    if (isDeferredToolStep(entry.message)) {
      const call = typeof ts === "number" ? callsByAt.get(ts) : undefined;
      const next = { modelKey, gen: pendingGen + (call?.gen ?? 0) };
      if (id) pendingById.set(id, next);
      if (!hasParent) linearPending = next;
      continue;
    }
    const output = outputTokens(entry.message);
    if (typeof ts === "number" && output !== undefined) {
      outputByTimestamp.set(ts, output);
      if (pendingGen > 0) genExtraByAt.set(ts, (genExtraByAt.get(ts) ?? 0) + pendingGen);
    }
    if (!hasParent) linearPending = undefined;
  }
  const timing = emptyModelTiming();
  for (const call of callsByAt.values()) {
    const extra = genExtraByAt.get(call.at) ?? 0;
    addCall(timing, extra > 0 ? { ...call, gen: call.gen + extra } : call, outputByTimestamp.get(call.at));
  }
  return timing;
}

/** One reply group (a prompt's assistant calls): the session math over just these calls. */
export function turnModelTiming(messages: readonly {
  modelTiming?: TimingCall;
  stopReason?: unknown;
  provider?: string;
  model?: string;
  usage?: {
    input?: unknown;
    output?: unknown;
    cacheRead?: unknown;
    cacheWrite?: unknown;
    totalTokens?: unknown;
    billed?: { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown };
    carried?: unknown;
    cost?: { total?: unknown };
  };
}[]): ModelTiming | null {
  let timing: ModelTiming | null = null;
  let pendingGen = 0;
  let pendingKey = "";
  for (const message of messages) {
    const key = `${message.provider ?? ""}\0${message.model ?? ""}`;
    if (key !== pendingKey) {
      pendingGen = 0;
      pendingKey = key;
    }
    const call = message.modelTiming;
    if (isDeferredToolStep(message)) {
      if (call) {
        timing ??= emptyModelTiming();
        addCall(timing, call, undefined);
        pendingGen += call.gen;
      }
      continue;
    }
    const output = outputTokens(message);
    if (call) {
      timing ??= emptyModelTiming();
      addCall(timing, pendingGen > 0 && output !== undefined ? { ...call, gen: call.gen + pendingGen } : call, output);
    }
    pendingGen = 0;
  }
  return timing;
}
