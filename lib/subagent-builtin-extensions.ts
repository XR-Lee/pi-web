import { DefaultPackageManager, type InlineExtension, type SettingsManager } from "@earendil-works/pi-coding-agent";
import { BUILTIN_EXTENSION_PREFIX, createBuiltinExtensions } from "./builtin-extensions";
import { subagentUsesBuiltinExtensions } from "./subagents";
import { AGY_EXTENSION_REF, agyExtensionPaths, extensionRef } from "./agy";
import { samePath } from "./paths";

const CHILD_BUILTINS = ["mcp", "codemode", "tool-search"] as const;

/**
 * Resource-loader options that give a child pi's built-in MCP, codemode and tool_search extensions
 * when its profile names MCP servers or lists `codemode`/`tool_search`: the same factories as a main
 * session, MCP narrowed to the profile's servers and read from the parent's directory. They honor
 * `-builtin:<name>` in `extensions`. A child that loads extensions gets them through pi's own resolution;
 * one that does not gets the enabled ones as `-e builtin:<name>` paths (`pi --no-extensions -e builtin:mcp`).
 * `providerExtensions` (refs of the extension providing the child's model, `extensionRef()`) load the same way,
 * only while still installed and enabled, or the built-in agy while on: they come from a session file, which
 * must not pick code to run. `providerExtensions` in the result are the refs that passed.
 */
export async function subagentBuiltinExtensionOptions(
  resources: { tools: readonly string[]; loadExtensions: boolean; mcpServers?: readonly string[]; providerExtensions?: readonly string[] },
  configCwd: string,
  agentDir: string,
  settingsManager: SettingsManager,
): Promise<{ extensionFactories: InlineExtension[]; additionalExtensionPaths: string[]; providerExtensions: string[] }> {
  const builtins = subagentUsesBuiltinExtensions(resources);
  const refs = (resources.providerExtensions ?? []).map(extensionRef);
  // Pi Web's own agy is no pi resource: `load_extensions` does not bring it.
  const agy = refs.includes(AGY_EXTENSION_REF) ? agyExtensionPaths(settingsManager, agentDir) : [];
  const agyRefs = agy.length > 0 ? [AGY_EXTENSION_REF] : [];
  const others = resources.loadExtensions ? [] : refs.filter((ref) => ref !== AGY_EXTENSION_REF);
  if (!builtins && others.length === 0) return { extensionFactories: [], additionalExtensionPaths: agy, providerExtensions: agyRefs };
  const extensionFactories = builtins ? await createBuiltinExtensions({ servers: resources.mcpServers ?? [], configCwd }) : [];
  if (resources.loadExtensions) return { extensionFactories, additionalExtensionPaths: agy, providerExtensions: agyRefs };
  const resolved = await new DefaultPackageManager({ cwd: configCwd, agentDir, settingsManager, builtinExtensions: [...CHILD_BUILTINS] })
    .resolve(async () => "skip");
  const installed = others.filter((path) => resolved.extensions.some((resource) => resource.enabled && samePath(resource.path, path)));
  const additionalExtensionPaths = [
    ...(builtins ? CHILD_BUILTINS : [])
      .map((name) => `${BUILTIN_EXTENSION_PREFIX}${name}`)
      .filter((path) => resolved.extensions.find((resource) => resource.path === path)?.enabled !== false),
    ...agy,
    ...installed,
  ];
  return { extensionFactories, additionalExtensionPaths, providerExtensions: [...agyRefs, ...installed] };
}
