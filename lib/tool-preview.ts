import type { ToolCallContent } from "./types";
import { truncateText } from "./truncate-text";
import { bridgeMutationPath, extractAgyWebSearchQuery, toolPresentation } from "./tool-names";

function readable(value: unknown, separator = ", "): string | null {
  if (typeof value === "string") return value.trim() ? value : null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value) && value.every((item) => item === null || typeof item !== "object")) {
    return value.map((item) => readable(item)).filter(Boolean).join(separator) || null;
  }
  return null;
}

/** A leading `cd <cwd> &&` (or `;`) repeats the session cwd on every row; any other `cd` is kept. */
function stripCwdPrefix(command: string, cwd?: string): string {
  const root = cwd?.replace(/[\\/]+$/, "");
  if (!root) return command;
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^\\s*cd\\s+(["']?)${escaped}[\\\\/]?\\1\\s*(?:&&|;)\\s*`).exec(command);
  return match && match[0].length < command.length ? command.slice(match[0].length) : command;
}

/** Header text, not serialization: bounded traversal also tolerates cyclic extension arguments. */
export function getToolPreview(block: ToolCallContent, cwd?: string): { text: string; path?: string } {
  const input = block.input;
  if (!input || typeof input !== "object") return { text: "" };
  const presentation = block.toolName ? toolPresentation(block.toolName, input) : undefined;
  // A catch-all's label is its title and its kind is the icon: neither is repeated as the preview.
  const isCatchAll = Boolean(block.toolName && /^[a-z][a-z0-9]*_tool$/.test(block.toolName) && typeof input.title === "string");
  const title = isCatchAll && presentation?.label === input.title ? input.title as string : undefined;
  const repeatsTitle = (value: string) => Boolean(title && title.includes(value.trim()));

  // A bridge move/delete always targets its destination/deleted path, before generic query/pattern keys.
  const mutationPath = block.toolName ? bridgeMutationPath(block.toolName, input) : null;
  if (mutationPath) return { text: repeatsTitle(mutationPath) ? "" : mutationPath, path: mutationPath };

  for (const key of ["command", "pattern", "query"]) {
    const text = readable(input[key], key === "command" ? " " : ", ");
    if (text && !repeatsTitle(text)) return { text: truncateText(key === "command" ? stripCwdPrefix(text, cwd) : text, 120) };
  }
  // Legacy agy search_web records may only carry the query inside `title` ("\"...\" on Web").
  const webQuery = isCatchAll && !title ? extractAgyWebSearchQuery(input.title) : null;
  if (webQuery) return { text: truncateText(webQuery, 120) };

  for (const key of ["path", "file_path"]) {
    const path = input[key];
    if (typeof path === "string" && path.trim() && !repeatsTitle(path)) return { text: path, path };
  }
  const values = Object.entries(input)
    .filter(([key]) => !isCatchAll || (key !== "kind" && key !== "title"))
    .map(([, value]) => value);
  for (const value of values) {
    const text = readable(value);
    if (text && !repeatsTitle(text)) return { text: truncateText(text, 120) };
  }
  if (isCatchAll) return { text: "" };
  let budget = 100;
  const nested = (value: unknown, depth = 0): string => {
    if (--budget < 0 || depth > 8) return "";
    const text = readable(value);
    if (text !== null) return truncateText(text, 120);
    if (!value || typeof value !== "object") return "";
    if (Array.isArray(value)) return truncateText(value.slice(0, 100).map((item) => nested(item, depth + 1)).filter(Boolean).join(", "), 120);
    for (const inner of Object.values(value)) {
      const text = nested(inner, depth + 1);
      if (text) return text;
    }
    return "";
  };
  return { text: nested(input) };
}
