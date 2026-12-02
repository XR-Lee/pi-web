/**
 * Display-only restoration for the exact envelope emitted by pi's
 * `_expandSkillCommand` (and pi-web's multi-skill expansion using the same
 * envelope), plus helpers for leading `/skill:<name>` prefixes in the composer.
 * The expanded text remains the stored session input.
 */
export interface ParsedSkillBlock {
  name: string;
  location: string;
  body: string;
}

export interface ParsedSkillExpansion {
  skills: ParsedSkillBlock[];
  args: string;
}

const SKILL_OPEN_PREFIX = `<skill name="`;
const SKILL_OPEN_RE = /^<skill name="([^"\n]+)" location="([^"\n]+)">\n(References are relative to [^\n]+\.\n\n)/;
// Lazy body match with exact `\n\n` or EOF boundary after `\n</skill>`: skips literal
// `\n</skill>\n...` examples inside a skill body while never swallowing a user's trailing
// question or `<quote>` that contains `</skill>`.
const SKILL_FINAL_CLOSE_RE = /^([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/;
const SKILL_CLOSE_SEP = "\n</skill>\n\n";
const LEADING_SKILL_SPACE_RE = /^\/skill:([^\s/]+)[ \t]+/;
const LEADING_SKILL_BARE_RE = /^\/skill:([^\s/]+)$/;

/**
 * Parse one or more leading SDK-shaped `<skill>` blocks and optional trailing
 * arguments.
 *
 * Each boundary requires the exact closing tag followed by another complete
 * opening envelope (or the final closing tag at the end of the message), so
 * literal `</skill>` examples inside a skill body never truncate a block early.
 */
export function parseSkillExpansion(text: string): ParsedSkillExpansion | null {
  if (!text.startsWith(SKILL_OPEN_PREFIX)) return null;

  const skills: ParsedSkillBlock[] = [];
  let pos = 0;

  while (pos < text.length) {
    const openMatch = SKILL_OPEN_RE.exec(text.slice(pos));
    if (!openMatch) return null;

    const [, name, location, refHeader] = openMatch;
    const bodyStart = pos + openMatch[0].length - refHeader.length;

    // Look for the next expanded skill envelope separated by `\n</skill>\n\n`.
    let nextSkillPos = -1;
    let closePos = -1;
    let searchFrom = bodyStart;
    while (true) {
      const sepIndex = text.indexOf(SKILL_CLOSE_SEP, searchFrom);
      if (sepIndex === -1) break;
      const candidatePos = sepIndex + SKILL_CLOSE_SEP.length;
      if (text.startsWith(SKILL_OPEN_PREFIX, candidatePos) && SKILL_OPEN_RE.test(text.slice(candidatePos))) {
        closePos = sepIndex;
        nextSkillPos = candidatePos;
        break;
      }
      searchFrom = sepIndex + 1;
    }

    if (nextSkillPos !== -1) {
      skills.push({ name, location, body: text.slice(bodyStart, closePos) });
      pos = nextSkillPos;
      continue;
    }

    // Final block: lazy body match with an exact `\n</skill>` + (`\n\n` | EOF)
    // boundary skips inline `\n</skill>\n...` examples while preserving any
    // `</skill>` that appears later in the user's question or `<quote>`.
    const tailMatch = SKILL_FINAL_CLOSE_RE.exec(text.slice(bodyStart));
    if (!tailMatch) return null;
    skills.push({ name, location, body: tailMatch[1] });
    return { skills, args: tailMatch[2] ?? "" };
  }

  return null;
}

/**
 * Restore one or more complete SDK skill expansions to their compact command form.
 */
export function skillExpansionToCommand(text: string): string | null {
  const parsed = parseSkillExpansion(text);
  if (!parsed) return null;
  const prefix = parsed.skills.map((skill) => `/skill:${skill.name}`).join(" ");
  return parsed.args ? `${prefix} ${parsed.args}` : prefix;
}

/** Expanded display excludes the SDK envelope and the separately shown arguments. */
export function skillExpansionBody(text: string): string | null {
  const parsed = parseSkillExpansion(text);
  if (!parsed) return null;
  if (parsed.skills.length === 1) return parsed.skills[0].body;
  return parsed.skills.map((skill) => `### /skill:${skill.name}\n\n${skill.body}`).join("\n\n---\n\n");
}

/**
 * Split leading `/skill:<name>` tokens from composer or submitted text.
 *
 * By default (`allowBareFinal: false`), only tokens followed by whitespace are
 * extracted so a half-typed `/skill:rev` in a saved draft is never turned into
 * a chip prematurely. Pass `allowBareFinal: true` for completed submissions,
 * edit restoration, history recall, and server-side expansion.
 */
export function splitSkillPrefix(
  text: string,
  options?: { allowBareFinal?: boolean },
): { skills: string[]; rest: string } {
  const allowBareFinal = options?.allowBareFinal === true;
  const skills: string[] = [];
  const seen = new Set<string>();
  let rest = text;

  while (rest.startsWith("/skill:")) {
    const spaceMatch = LEADING_SKILL_SPACE_RE.exec(rest);
    if (spaceMatch) {
      const name = spaceMatch[1];
      if (!seen.has(name)) {
        seen.add(name);
        skills.push(name);
      }
      rest = rest.slice(spaceMatch[0].length);
      continue;
    }
    if (allowBareFinal) {
      const bareMatch = LEADING_SKILL_BARE_RE.exec(rest);
      if (bareMatch) {
        const name = bareMatch[1];
        if (!seen.has(name)) {
          seen.add(name);
          skills.push(name);
        }
        rest = "";
      }
    }
    break;
  }

  return { skills, rest };
}

/**
 * Draft form: serialize attached skills as leading `/skill:<name> ` prefixes
 * (always ending with a space while skills are present so `splitSkillPrefix`
 * round-trips them cleanly without touching partial `/skill:` typing).
 */
export function joinSkillDraft(skills: readonly string[], value: string): string {
  if (!skills.length) return value;
  const prefix = skills.map((name) => `/skill:${name}`).join(" ");
  return `${prefix} ${value}`;
}

/** Submitted prompt form: leading `/skill:<name>` tokens plus optional trimmed message. */
export function buildSkillPrompt(skills: readonly string[], message: string): string {
  const trimmed = message.trim();
  if (!skills.length) return trimmed;
  const prefix = skills.map((name) => `/skill:${name}`).join(" ");
  return trimmed ? `${prefix} ${trimmed}` : prefix;
}
