export const IGNORED_FILE_NAMES = new Set([
  "node_modules", ".git", ".next", "dist", "build", "__pycache__",
  ".venv", "venv", ".tox", ".nox", ".ruff_cache",
  ".turbo", ".cache", "coverage", ".pytest_cache", ".mypy_cache",
  "target", "vendor", ".DS_Store",
]);

export const IGNORED_FILE_SUFFIXES = [".pyc"];

export function isIgnoredEntryName(name: string): boolean {
  return IGNORED_FILE_NAMES.has(name) || IGNORED_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}
