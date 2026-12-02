import { isAbsolute } from "node:path";
import type { LoadExtensionsResult } from "@earendil-works/pi-coding-agent";

// globalThis survives hot reload; a module-level Map would not.
const g = globalThis as typeof globalThis & { __piProviderExtensions?: Map<string, string> };
const providerExtensions = (g.__piProviderExtensions ??= new Map());

/**
 * An `extensionsOverride` step that remembers which extension file registers each model provider,
 * read from the registrations pi queues while loading (it keeps no record once they are applied).
 * shortcut: keyed by provider only, last load wins; key by project if two projects ship different extensions for one provider.
 */
export function recordProviderExtensions(result: LoadExtensionsResult): LoadExtensionsResult {
  const record = (provider: string, path: string) => {
    if (isAbsolute(path)) providerExtensions.set(provider, path); // not inline or builtin:<name>
  };
  for (const { name, extensionPath } of result.runtime.pendingProviderRegistrations) record(name, extensionPath);
  for (const { provider, extensionPath } of result.runtime.pendingNativeProviderRegistrations) record(provider.id, extensionPath);
  return result;
}

/** The extension file that registered `provider` in a loaded session, if any. */
export function providerExtensionPath(provider: string): string | undefined {
  return providerExtensions.get(provider);
}
