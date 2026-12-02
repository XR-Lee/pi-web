import type { AssistantMessage, ToolCallContent, ToolResultMessage } from "./types";

export const AGY_TODO_TOOL = "agy_todo";

type PlanStep = { content: string; status: "completed" | "inProgress" | "pending" | "unknown" };
export type AgyTodoPlan = { steps: PlanStep[]; completed: number; current?: PlanStep };

export function readAgyTodoPlan(block: ToolCallContent, result?: ToolResultMessage): AgyTodoPlan | undefined {
  if (block.toolName !== AGY_TODO_TOOL) return;
  // The bridge's structured input arrives before the result, but incomplete JSON and failures aren't plans.
  // shortcut: promote structured snapshots only; add a result parser if Markdown-only history needs promotion.
  const entries = block.input?.entries;
  if (block.rawInput !== undefined || result?.isError || !Array.isArray(entries)) return;
  const steps: PlanStep[] = [];
  let completed = 0;
  for (const entry of entries) {
    if (!entry || typeof entry.content !== "string" || !entry.content.trim()) return;
    const status = entry.status === "completed" || entry.status === "done" ? "completed"
      : entry.status === "in_progress" ? "inProgress"
      : entry.status === "pending" || entry.status === "not_started" ? "pending"
      : "unknown";
    if (status === "completed") completed++;
    steps.push({ content: entry.content, status });
  }
  return { steps, completed, current: steps.find((step) => step.status === "inProgress")
    ?? steps.find((step) => step.status !== "completed") ?? steps.at(-1) };
}

/**
 * Take plan updates out of the timeline without changing block identities, source messages or result payloads.
 * `keepLast` leaves the message's last update in place (a settled turn shows it as one Plan row).
 */
export function splitAgyTodo(message: AssistantMessage, results: ReadonlyMap<string, ToolResultMessage>, keepLast = false) {
  let plan: AgyTodoPlan | undefined;
  const updates = new Set<AssistantMessage["content"][number]>();
  for (const block of message.content) {
    if (block.type !== "toolCall" || block.toolName !== AGY_TODO_TOOL) continue;
    const result = results.get(block.toolCallId);
    if (!result && (message.stopReason === "aborted" || message.stopReason === "error")) continue;
    const next = readAgyTodoPlan(block, result);
    if (!next) continue;
    plan = next;
    updates.add(block);
  }
  if (!plan) return { plan, timeline: message };
  if (keepLast) updates.delete([...updates].at(-1)!);
  const rest = message.content.filter((block) => !updates.has(block));
  return {
    plan,
    timeline: rest.length || ["error", "aborted", "length"].includes(message.stopReason ?? "")
      ? { ...message, content: rest } : null,
  };
}
