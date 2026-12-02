import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { stripFrontmatter } from "@earendil-works/pi-coding-agent";

export interface ExpandableSkill {
  name: string;
  filePath?: string;
  baseDir?: string;
}

const LEADING_SKILL_TOKEN_RE = /^\/skill:([^\s/]+)(?:([ \t]+)|$)/;

/**
 * Expand 2+ leading `/skill:<name>` commands using the exact `<skill>` envelope
 * emitted by pi's `_expandSkillCommand`.
 *
 * Messages with 0 or 1 leading known skills are returned unchanged so pi's own
 * SDK handles single-skill expansion natively. When a matched skill's file
 * cannot be read, throws a clear error so the submission fails cleanly and the
 * composer can restore the user's draft.
 */
export function expandMultiSkillCommand(
  text: string,
  skills: readonly ExpandableSkill[],
  readFile: (path: string) => string = (path) => readFileSync(path, "utf-8"),
): string {
  if (!text.startsWith("/skill:") || skills.length === 0) return text;

  const byName = new Map<string, ExpandableSkill>();
  for (const skill of skills) {
    if (skill.name && skill.filePath && !byName.has(skill.name)) {
      byName.set(skill.name, skill);
    }
  }
  if (byName.size === 0) return text;

  const matched: ExpandableSkill[] = [];
  const seen = new Set<string>();
  let rest = text;
  let tokenCount = 0;

  while (rest.startsWith("/skill:")) {
    const match = LEADING_SKILL_TOKEN_RE.exec(rest);
    if (!match) break;
    const skill = byName.get(match[1]);
    if (!skill) break;
    tokenCount += 1;
    if (!seen.has(skill.name)) {
      seen.add(skill.name);
      matched.push(skill);
    }
    rest = rest.slice(match[0].length);
  }

  // Let pi SDK handle 0 or 1 skill natively (unless duplicate `/skill:a /skill:a` was typed).
  if (tokenCount < 2) return text;

  const blocks: string[] = [];
  for (const skill of matched) {
    if (!skill.filePath) continue;
    let raw: string;
    try {
      raw = readFile(skill.filePath);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to load skill "${skill.name}": ${reason}`);
    }
    const body = stripFrontmatter(raw).trim();
    const baseDir = skill.baseDir || dirname(skill.filePath);
    blocks.push(`<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${baseDir}.\n\n${body}\n</skill>`);
  }

  if (!blocks.length) return text;
  const args = rest.trim();
  return args ? `${blocks.join("\n\n")}\n\n${args}` : blocks.join("\n\n");
}
