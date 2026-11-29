/** Server-observed family completion boundaries, shared by all running-route requests. */
// shortcut: completion history is process-local; add durable delivery only if missed/offline runs must be recovered.
const key = Symbol.for("pi-web:completion-snapshot");
interface CompletionState { pending: Set<string>; completedAt: Record<string, number>; completedAtVersion: number }
const globalState = globalThis as typeof globalThis & { [key]?: CompletionState };

export function noteSessionCompletionSnapshot(pendingIds: readonly string[], now: number) {
  const state = globalState[key] ??= { pending: new Set(), completedAt: {}, completedAtVersion: now };
  state.completedAtVersion ??= now; // Hot reload may retain a snapshot from before versioning.
  const pending = new Set(pendingIds);
  // Copy on change so overlapping polls retain the table for their own version.
  let changed: Record<string, number> | undefined;
  for (const id of state.pending) if (!pending.has(id)) (changed ??= { ...state.completedAt })[id] = now;
  for (const id of pending) if (Object.hasOwn(state.completedAt, id)) delete (changed ??= { ...state.completedAt })[id];
  state.pending = pending;
  if (changed) {
    state.completedAt = changed;
    state.completedAtVersion++;
  }
  return { completedAt: state.completedAt as Readonly<Record<string, number>>, completedAtVersion: state.completedAtVersion };
}

export function noteSessionCompletions(pendingIds: readonly string[], now: number): Record<string, number> {
  return { ...noteSessionCompletionSnapshot(pendingIds, now).completedAt };
}
