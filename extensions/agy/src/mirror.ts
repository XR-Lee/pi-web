// ACP tool_call state → pi mirror tool calls/results shaped for pi-web's renderers.
import fs from "node:fs/promises";

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export interface ToolState {
  id: string;
  kind?: string;
  name?: string;
  title?: string;
  status: ToolStatus;
  rawInput?: any;
  rawOutput?: any;
  content: any[];
  locations: { path: string; line?: number }[];
  /** The ACP turn ended while the tool was still running (agy keeps it in the background). */
  background?: boolean;
  holding?: boolean;
  /** Process exited or session was cancelled. */
  aborted?: string;
  /** pi-web's card details of the sub-agent this call started (links the card to the child session). */
  subagent?: Record<string, any>;
}

/** Only the delegation tool gets a subagent card; agy may put a hex hash after the server name. */
export const isSubagentTool = (name: string | undefined) => !!name && /^mcp_pi_(?:[0-9a-f]+_)?Agent$/.test(name);

const FOLLOWUP_TITLES = new Map([["get_subagent_result", "pi agent: get result"], ["steer_subagent", "pi agent: steer"], ["abort_subagent", "pi agent: stop"]]);
/** Our relay's other three tools; pi-web leaves their cards out of the turn's tool count. */
const followupTitle = (name: string | undefined) => FOLLOWUP_TITLES.get(/^mcp_pi_(?:[0-9a-f]+_)?(\w+)$/.exec(name ?? "")?.[1] ?? "");

export const MIRROR_TOOLS = ["agy_bash", "agy_edit", "agy_write", "agy_read", "agy_tool", "agy_todo"] as const;

export function mergeToolUpdate(prev: ToolState | undefined, u: any): ToolState {
  const s: ToolState = prev ?? { id: u.toolCallId, status: "pending", content: [], locations: [] };
  if (u.kind) s.kind = u.kind;
  if (u.name) s.name = u.name;
  if (u.title) s.title = u.title;
  if (u.status) s.status = u.status;
  if (u.rawInput !== undefined) s.rawInput = u.rawInput;
  if (u.rawOutput !== undefined) s.rawOutput = u.rawOutput;
  if (Array.isArray(u.content)) s.content = u.content;
  if (Array.isArray(u.locations)) s.locations = u.locations;
  return s;
}

export function isFinished(s: ToolState): boolean {
  return s.status === "completed" || s.status === "failed" || !!s.aborted;
}

export function isTerminal(s: ToolState): boolean {
  return !!s.background || isFinished(s);
}

function inputOf(s: ToolState): Record<string, any> {
  return s.rawInput && typeof s.rawInput === "object" ? s.rawInput : {};
}

function pick(obj: Record<string, any>, ...keys: string[]): any {
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
  return undefined;
}

function diffBlock(s: ToolState): { path: string; oldText?: string | null; newText: string } | undefined {
  return s.content.find((c) => c?.type === "diff");
}

function primaryPath(s: ToolState): string | undefined {
  return diffBlock(s)?.path ?? s.locations[0]?.path ?? pick(inputOf(s), "Path", "path", "AbsolutePath", "TargetFile", "file_path");
}

const AGY_SUBAGENT = "invoke_subagent";
const AGY_SUBAGENT_NOTE = "Dispatched to an agy built-in subagent. It runs inside agy: its model, tool calls and output are not visible in pi; agy relays the result in its reply.";
const MAX_WRITE_PREVIEW = 32_000;
const MAX_EDIT_ARG = 24_000;
const MAX_PATCH_CHARS = 40_000;

// V8 slices can retain the entire tool output. Copy only the displayed UTF-16 code units.
function copySlice(text: string, start: number, end?: number): string {
  return Buffer.from(text.slice(start, end), "utf16le").toString("utf16le");
}

function preview(text: string, limit: number): string {
  return text.length <= limit ? text : copySlice(text, 0, limit) + `\n… (truncated, ${text.length} chars total; open the file to view all)`;
}

const previewAliases = new Map(Object.entries({
  Query: "query", Url: "query", URL: "query", Pattern: "pattern", Glob: "pattern",
  SearchPath: "path", SearchDirectory: "path", Directory: "path", Path: "path", AbsolutePath: "path",
}));

function stepEntries(s: ToolState) {
  const steps = s.rawInput?.steps;
  if (s.name !== "update_steps" || !Array.isArray(steps)) return undefined;
  return steps.map((step) => ({ content: step?.title, status: step?.status === "done" ? "completed" : step?.status }));
}

/** pi tool name + arguments for a mirror call. Arguments only drive pi-web's display. */
export function mirrorCall(s: ToolState): { name: string; args: Record<string, any> } {
  const entries = stepEntries(s);
  if (entries) return { name: "agy_todo", args: { entries } };
  const input = inputOf(s);
  if (s.kind === "execute") {
    const command = pick(input, "CommandLine", "command", "Command", "cmd") ?? s.title ?? "";
    return { name: "agy_bash", args: { command: String(command) } };
  }
  if (s.kind === "edit") {
    const d = diffBlock(s);
    const path = primaryPath(s) ?? s.title ?? "";
    const oldText = d?.oldText ?? pick(input, "Target", "TargetContent", "old_string", "oldText");
    const newText = d?.newText ?? pick(input, "Replacement", "ReplacementContent", "new_string", "newText");
    if (oldText != null && oldText !== "") return { name: "agy_edit", args: { path, oldText: preview(String(oldText), MAX_EDIT_ARG), newText: preview(String(newText ?? ""), MAX_EDIT_ARG) } };
    const content = d?.newText ?? pick(input, "Content", "content", "CodeContent") ?? "";
    return { name: "agy_write", args: { path, content: preview(String(content), MAX_WRITE_PREVIEW) } };
  }
  if (s.kind === "read") {
    const args: Record<string, any> = { path: primaryPath(s) ?? s.title ?? "" };
    const start = input.StartLine ?? input.startLine;
    const end = input.EndLine ?? input.endLine;
    if (typeof start === "number") args.startLine = start;
    if (typeof end === "number") args.endLine = end;
    return { name: "agy_read", args };
  }
  if (s.name === AGY_SUBAGENT) {
    // agy's built-in subagent: the task is all ACP shows; its model, tools and output stay inside agy
    const args: Record<string, any> = { title: `agy subagent: ${input.Role || input.TypeName || "task"}` };
    if (input.TypeName) args.type = input.TypeName;
    if (input.Prompt) args.task = preview(String(input.Prompt), MAX_EDIT_ARG);
    if (s.kind) args.kind = s.kind;
    return { name: "agy_tool", args };
  }
  const title = isSubagentTool(s.name) ? `pi agent: ${input.description || input.subagent_type || input.resume || "task"}` : followupTitle(s.name) ?? s.title;
  const args: Record<string, any> = {};
  for (const [k, v] of Object.entries(input)) {
    if (k === "toolSummary" || k === "title" || k === "kind") continue;
    if (!["string", "number", "boolean"].includes(typeof v) || String(v).length > 500) continue;
    const alias = previewAliases.get(k);
    if (alias) args[alias] ??= v;
    else args[k] = v;
  }
  args.title = title ?? s.name ?? s.kind ?? "tool";
  if (s.kind) args.kind = s.kind;
  return { name: "agy_tool", args };
}

// agy prefixes command output with timing/exit lines (background commands omit the timing)
const COMMAND_PREAMBLE = /^(?:Created At:[^\n]*\n)?(?:Completed At:[^\n]*\n)?(?:Command exited with code -?\d+\.?\n)?\n?(?:Command output:\n)?/;
const MAX_RESULT = 20_000;
const LOCATE_MAX_BYTES = 1024 * 1024;

function textOf(s: ToolState): string {
  const parts: string[] = [];
  for (const c of s.content) {
    if (c?.type === "content" && c.content?.type === "text") parts.push(c.content.text);
  }
  if (parts.length === 0 && typeof s.rawOutput?.output === "string") parts.push(s.rawOutput.output);
  return parts.join("\n");
}

/** Command output keeps its end (errors and summaries are there, like pi's bash), anything else its start. */
function clip(text: string, keepEnd: boolean): string {
  if (text.length <= MAX_RESULT) return text;
  return keepEnd
    ? `… (truncated, ${text.length} chars total; the end is shown)\n${copySlice(text, -MAX_RESULT)}`
    : `${copySlice(text, 0, MAX_RESULT)}\n… (truncated, ${text.length} chars total)`;
}

export interface MirrorResult {
  content: { type: "text"; text: string }[];
  details: Record<string, any>;
  isError: boolean;
}

export async function mirrorResult(s: ToolState): Promise<MirrorResult> {
  const details: Record<string, any> = { ...s.subagent, agy: { title: s.title, kind: s.kind, name: s.name, status: s.status } };
  if (followupTitle(s.name)) details.kind = "pi-web-subagent-followup";
  const notes: string[] = [];
  if (s.aborted) return { content: [{ type: "text", text: s.aborted }], details, isError: true };
  if (s.background && s.status !== "completed" && s.status !== "failed") {
    return { content: [{ type: "text", text: "Still running in the background (managed by agy)." }], details, isError: false };
  }
  let text = textOf(s);
  let isError = s.status === "failed";
  if (s.kind === "execute") {
    if (/^(Created At:|Command exited with code)/.test(text)) text = text.replace(COMMAND_PREAMBLE, "");
    text = text.replace(/\r\n/g, "\n");
    const exit = s.rawOutput?.exit_code ?? s.rawOutput?.exitCode;
    if (typeof exit === "number") {
      details.agy.exitCode = exit;
      if (exit !== 0) { isError = true; notes.push(`exit ${exit}`); }
    }
    if (!text.trim() || text.trim() === "No output from the command.") text = "(no output)";
  } else if (s.kind === "edit") {
    const patch = await patchFor(s);
    text = text.trim() || (isError ? "Edit failed" : `Edited ${primaryPath(s) ?? ""}`);
    if (patch && patch.patch.length > MAX_PATCH_CHARS) notes.push(`(diff omitted: ${patch.patch.length} chars; open the file to view changes)`);
    else if (patch) {
      details.patch = patch.patch;
      if (!patch.located) details.agy.lineNumbersUnknown = true;
    }
  } else if (s.name === AGY_SUBAGENT && !isError) {
    text = AGY_SUBAGENT_NOTE; // "completed" only means dispatched
  } else if (!text.trim()) {
    const p = primaryPath(s);
    text = isError ? "Failed" : s.kind === "read" && p ? `Read ${p}` : planMarkdown(stepEntries(s) ?? []) || "Done";
  }
  text = clip(text, s.kind === "execute");
  if (notes.length) text = `${text}\n${notes.join(" ")}`;
  return { content: [{ type: "text", text }], details, isError };
}

/** Unified diff for an ACP diff block; line numbers come from locating newText in the current file. */
async function patchFor(s: ToolState): Promise<{ patch: string; located: boolean } | undefined> {
  const d = diffBlock(s);
  if (!d?.oldText) return undefined;
  let start = 1;
  let located = false;
  let atEof = false;
  try {
    // Only a unique, non-empty match in a small file supplies reliable line numbers.
    const st = await fs.stat(d.path);
    const current = st.isFile() && st.size <= LOCATE_MAX_BYTES ? await fs.readFile(d.path, "utf8") : "";
    const at = d.newText ? current.indexOf(d.newText) : -1;
    if (at >= 0 && current.indexOf(d.newText, at + 1) < 0) {
      for (let i = 0; i < at; i++) if (current.charCodeAt(i) === 10) start++;
      located = true;
      atEof = at + d.newText.length === current.length;
    }
  } catch {}
  if (!located) atEof = (d.oldText === "" || d.oldText.endsWith("\n")) !== (d.newText === "" || d.newText.endsWith("\n"));
  const patch = unifiedDiff(d.path, d.oldText, d.newText, start, DIFF_CONTEXT_LINES, atEof);
  return patch ? { patch, located } : undefined;
}

const DIFF_CONTEXT_LINES = 4;
const MYERS_MAX_EDIT_DISTANCE = 1024;

type RawDiffOp = { type: "eq" | "del" | "ins"; text: string };
type IndexedDiffOp = RawDiffOp & { oldIndex: number; newIndex: number };

function linesWithEol(text: string): string[] {
  if (text === "") return [];
  const norm = text.replace(/\r\n/g, "\n");
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < norm.length; i++) {
    if (norm.charCodeAt(i) === 10) {
      out.push(norm.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < norm.length) out.push(norm.slice(start));
  return out;
}

/** Longest increasing subsequence of unique common lines (patience anchors). */
function uniqueLineAnchors(a: string[], b: string[]): { ai: number; bi: number }[] {
  const aIndex = new Map<string, number>();
  for (let i = 0; i < a.length; i++) {
    const line = a[i];
    aIndex.set(line, aIndex.has(line) ? -1 : i);
  }
  const bIndex = new Map<string, number>();
  for (let i = 0; i < b.length; i++) {
    const line = b[i];
    if ((aIndex.get(line) ?? -1) < 0) continue;
    bIndex.set(line, bIndex.has(line) ? -1 : i);
  }
  const pairs: { ai: number; bi: number }[] = [];
  for (let i = 0; i < a.length; i++) {
    const line = a[i];
    if (aIndex.get(line) !== i) continue;
    const bi = bIndex.get(line);
    if (bi !== undefined && bi >= 0) pairs.push({ ai: i, bi });
  }
  if (pairs.length <= 1) return pairs;

  const tailIdx: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    const bi = pairs[i].bi;
    let lo = 0;
    let hi = tailIdx.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pairs[tailIdx[mid]].bi < bi) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tailIdx[lo - 1];
    tailIdx[lo] = i;
  }
  const anchors: { ai: number; bi: number }[] = [];
  for (let cur = tailIdx[tailIdx.length - 1]; cur >= 0; cur = prev[cur]) anchors.push(pairs[cur]);
  anchors.reverse();
  return anchors;
}

/** Myers O((N+M)D) line diff on trimmed cores; splits via unique common anchors when edit distance exceeds the bound. */
function diffLineSlice(a: string[], b: string[], depth: number, out: RawDiffOp[]): void {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  for (let i = 0; i < pre; i++) out.push({ type: "eq", text: a[i] });

  const aMid = pre === 0 && suf === 0 ? a : a.slice(pre, a.length - suf);
  const bMid = pre === 0 && suf === 0 ? b : b.slice(pre, b.length - suf);
  const n = aMid.length;
  const m = bMid.length;

  if (n === 0) {
    for (let i = 0; i < m; i++) out.push({ type: "ins", text: bMid[i] });
  } else if (m === 0) {
    for (let i = 0; i < n; i++) out.push({ type: "del", text: aMid[i] });
  } else {
    const max = Math.min(n + m, MYERS_MAX_EDIT_DISTANCE);
    const off = max;
    const v = new Int32Array(2 * max + 1);
    const trace: Int32Array[] = [];
    let foundD = -1;

    for (let d = 0; d <= max; d++) {
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])
          ? v[off + k + 1]
          : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && aMid[x] === bMid[y]) {
          x++;
          y++;
        }
        v[off + k] = x;
        if (x >= n && y >= m) {
          trace.push(v.slice(off - d, off + d + 1));
          foundD = d;
          break;
        }
      }
      if (foundD >= 0) break;
      trace.push(v.slice(off - d, off + d + 1));
    }

    if (foundD < 0) {
      const anchors = depth > 0 ? uniqueLineAnchors(aMid, bMid) : [];
      if (anchors.length > 0) {
        let pa = 0;
        let pb = 0;
        for (const { ai, bi } of anchors) {
          if (ai > pa || bi > pb) diffLineSlice(aMid.slice(pa, ai), bMid.slice(pb, bi), depth - 1, out);
          out.push({ type: "eq", text: aMid[ai] });
          pa = ai + 1;
          pb = bi + 1;
        }
        if (pa < n || pb < m) diffLineSlice(aMid.slice(pa), bMid.slice(pb), depth - 1, out);
      } else {
        for (let i = 0; i < n; i++) out.push({ type: "del", text: aMid[i] });
        for (let i = 0; i < m; i++) out.push({ type: "ins", text: bMid[i] });
      }
    } else {
      const rev: RawDiffOp[] = [];
      let x = n;
      let y = m;
      for (let d = foundD; d > 0; d--) {
        const prev = trace[d - 1];
        const prevOff = d - 1;
        const k = x - y;
        const prevK = k === -d || (k !== d && prev[prevOff + k - 1] < prev[prevOff + k + 1])
          ? k + 1
          : k - 1;
        const prevX = prev[prevOff + prevK];
        const prevY = prevX - prevK;
        while (x > prevX && y > prevY) {
          x--;
          y--;
          rev.push({ type: "eq", text: aMid[x] });
        }
        if (x > prevX) {
          x--;
          rev.push({ type: "del", text: aMid[x] });
        } else if (y > prevY) {
          y--;
          rev.push({ type: "ins", text: bMid[y] });
        }
      }
      while (x > 0 && y > 0) {
        x--;
        y--;
        rev.push({ type: "eq", text: aMid[x] });
      }
      for (let i = rev.length - 1; i >= 0; i--) out.push(rev[i]);
    }
  }

  for (let i = a.length - suf; i < a.length; i++) out.push({ type: "eq", text: a[i] });
}

function diffLineCore(a: string[], b: string[]): RawDiffOp[] {
  const raw: RawDiffOp[] = [];
  diffLineSlice(a, b, 4, raw);

  // Order deletions before insertions inside each contiguous change run for standard unified hunks.
  const ordered: RawDiffOp[] = [];
  let dels: RawDiffOp[] = [];
  let ins: RawDiffOp[] = [];
  const flush = () => {
    for (const op of dels) ordered.push(op);
    for (const op of ins) ordered.push(op);
    dels = [];
    ins = [];
  };
  for (const op of raw) {
    if (op.type === "del") dels.push(op);
    else if (op.type === "ins") ins.push(op);
    else {
      flush();
      ordered.push(op);
    }
  }
  flush();
  return ordered;
}

/** Multi-hunk unified diff with bounded context (4 lines, matching pi's built-in edit tool). */
export function unifiedDiff(file: string, oldText: string | null, newText: string, startLine = 1, contextLines = DIFF_CONTEXT_LINES, atEof = true): string {
  const a = oldText === null ? [] : linesWithEol(oldText);
  const b = linesWithEol(newText);
  const cleanFile = file.replace(/^\//, "");
  const header = `--- ${oldText === null ? "/dev/null" : "a/" + cleanFile}\n+++ b/${cleanFile}\n`;

  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  const aMid = a.slice(pre, a.length - suf);
  const bMid = b.slice(pre, b.length - suf);
  if (aMid.length === 0 && bMid.length === 0) return "";

  const leadCtx = Math.min(pre, contextLines);
  const trailCtx = Math.min(suf, contextLines);
  const rawOps: RawDiffOp[] = [];
  for (let i = pre - leadCtx; i < pre; i++) rawOps.push({ type: "eq", text: a[i] });
  for (const op of diffLineCore(aMid, bMid)) rawOps.push(op);
  for (let i = a.length - suf; i < a.length - suf + trailCtx; i++) rawOps.push({ type: "eq", text: a[i] });

  let oi = pre - leadCtx;
  let ni = pre - leadCtx;
  const ops: IndexedDiffOp[] = rawOps.map((op) => {
    if (op.type === "eq") return { ...op, oldIndex: oi++, newIndex: ni++ };
    if (op.type === "del") return { ...op, oldIndex: oi++, newIndex: ni };
    return { ...op, oldIndex: oi, newIndex: ni++ };
  });

  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type === "eq") continue;
    const start = Math.max(0, i - contextLines);
    const end = Math.min(ops.length, i + contextLines + 1);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end) prev.end = end;
    else ranges.push({ start, end });
  }

  const hunks = ranges.map(({ start, end }) => {
    const slice = ops.slice(start, end);
    let oldCount = 0;
    let newCount = 0;
    const body: string[] = [];
    for (const op of slice) {
      const hasNl = op.text.endsWith("\n");
      const text = hasNl ? op.text.slice(0, -1) : op.text;
      if (op.type === "eq") { oldCount++; newCount++; body.push(" " + text); }
      else if (op.type === "del") { oldCount++; body.push("-" + text); }
      else { newCount++; body.push("+" + text); }
      if (!hasNl && atEof) body.push("\\ No newline at end of file");
    }
    const oldStart = oldCount === 0 ? startLine + slice[0].oldIndex - 1 : startLine + slice[0].oldIndex;
    const newStart = newCount === 0 ? startLine + slice[0].newIndex - 1 : startLine + slice[0].newIndex;
    return `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n${body.join("\n")}`;
  });

  return `${header}${hunks.join("\n")}\n`;
}

/** ACP plan entries → markdown checklist. */
export function planMarkdown(entries: any[]): string {
  return entries
    .map((e) => `- [${e?.status === "completed" ? "x" : " "}] ${e?.status === "in_progress" ? "**in progress** " : ""}${e?.content || "(unnamed step)"}`)
    .join("\n");
}
