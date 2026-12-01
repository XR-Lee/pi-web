const fileNameOrder = new Intl.Collator(undefined, { numeric: true });

export function sortFileTreeSiblings<T extends { name: string; isDir: boolean }>(entries: readonly T[], nameDescending: boolean): T[] {
  const direction = nameDescending ? -1 : 1;
  return [...entries].sort((a, b) => a.isDir === b.isDir
    ? direction * fileNameOrder.compare(a.name, b.name)
    : a.isDir ? -1 : 1);
}
