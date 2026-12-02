import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, getCurrentTools } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

// Stands in for pi-agy-acp: an extension that provides a model and the tools its replies use.
const PROVIDER_EXTENSION = `
export default function (pi) {
  pi.registerProvider(globalThis.__testProviderExtension);
  pi.registerTool({ name: "prov_tool", label: "prov", description: "provider tool", parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }) });
}
`;
const OTHER_EXTENSION = `
export default function (pi) {
  pi.registerTool({ name: "other_tool", label: "other", description: "unrelated", parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }) });
}
`;

test("a child on an extension's model loads only that extension, also when reopened", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "subagent-provider-ext-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  await mkdir(join(dir, "extensions"), { recursive: true });
  const extensionPath = join(dir, "extensions", "provider.js");
  await writeFile(extensionPath, PROVIDER_EXTENSION);
  await writeFile(join(dir, "extensions", "other.js"), OTHER_EXTENSION);
  await mkdir(join(dir, "agents"), { recursive: true });
  await writeFile(join(dir, "agents", "plain.md"), "---\ndescription: Plain\nrun_in_background: false\ntools: read\n---\nCHILD\n");

  const faux = fauxProvider({ models: [{ id: "faux-model" }] });
  globalThis.__testProviderExtension = faux.provider;
  const jiti = createJiti(import.meta.url);
  const { recordProviderExtensions } = await jiti.import("./provider-extensions.ts");
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  const services = await createAgentSessionServices({ cwd: dir, agentDir: dir, modelRuntime, settingsManager: SettingsManager.inMemory(),
    resourceLoaderOptions: { extensionsOverride: recordProviderExtensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  const { session: parentSession } = await createAgentSessionFromServices({
    services, sessionManager: SessionManager.create(dir, join(dir, "sessions")), model: faux.getModel("faux-model"),
  });

  const { createSubagentController } = await jiti.import("./subagent-runtime.ts");
  const { readSubagentSessionResources } = await jiti.import("./subagents.ts");
  const { AgentSessionWrapper, startRpcSession } = await jiti.import("./rpc-manager.ts");
  const parentId = parentSession.sessionId;
  const children = [];
  const parent = { inner: parentSession, cwd: dir, sessionFile: parentSession.sessionFile, isAlive: () => true, isClosing: () => false, isRunning: () => false };
  const controller = createSubagentController({
    getSession: (id) => (id === parentId ? parent : children.find((child) => child.inner.sessionId === id)),
    registerSession(inner) {
      const wrapper = new AgentSessionWrapper(inner, { chatOnly: false });
      wrapper.start();
      wrapper.beginExtensionBinding();
      children.push(wrapper);
    },
    reopenSession: async () => { throw new Error("unused"); },
    resolveSessionPath: async () => children.at(-1)?.sessionFile ?? null,
    invalidateSessionList() {},
    isSubagentsEnabled: () => true,
  });
  t.after(async () => {
    for (const child of children) if (child.isAlive()) await child.shutdown();
    parentSession.dispose();
    delete globalThis.__testProviderExtension;
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  let declared;
  faux.setResponses([(context) => { declared = getCurrentTools(context.messages).map((tool) => tool.name); return fauxAssistantMessage([fauxText("done")]); }]);
  const execution = await controller.extensionRuntime.start({
    parentContext: { sessionManager: parentSession.sessionManager }, parentToolCallId: "start", profile: "plain", task: "work", description: "work",
  });
  const done = await execution.completion;
  assert.equal(done.status, "completed", done.error);
  assert.deepEqual(declared.sort(), ["prov_tool", "read"]);
  const child = children.at(-1);
  assert.ok(!child.inner.getAllTools().some((tool) => tool.name === "other_tool"), "unrelated extensions stay unloaded");

  // Kept out of `tools`/`loadExtensions`, which older readers validate strictly; read back merged.
  const entries = child.inner.sessionManager.getEntries();
  const snapshot = entries.findLast((entry) => entry.customType === "pi-web:subagent").data.resourceSnapshot;
  assert.deepEqual([snapshot.tools, snapshot.loadExtensions, snapshot.providerExtensions, snapshot.providerExtensionTools],
    [["read"], false, [extensionPath], ["prov_tool"]]);
  // Its tools are admitted only once the extension passes on reopen (rpc-manager).
  const resources = readSubagentSessionResources(entries);
  assert.deepEqual([resources.tools, resources.providerExtensions, resources.providerExtensionTools], [["read"], [extensionPath], ["prov_tool"]]);

  // Reopened from its snapshot, the child loads the extension again.
  const file = child.sessionFile;
  const id = child.inner.sessionId;
  await child.shutdown();
  const reopened = (await startRpcSession(id, file)).session;
  children.push(reopened);
  await reopened.waitUntilReady();
  faux.setResponses([(context) => { declared = getCurrentTools(context.messages).map((tool) => tool.name); return fauxAssistantMessage([fauxText("again")]); }]);
  await reopened.inner.prompt("again");
  assert.deepEqual(declared.sort(), ["prov_tool", "read"]);
});

test("a snapshot's provider extension loads only while installed and enabled", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "subagent-provider-ext-off-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "extensions"), { recursive: true });
  const installed = join(dir, "extensions", "provider.js");
  await writeFile(installed, PROVIDER_EXTENSION);
  const { subagentBuiltinExtensionOptions } = await createJiti(import.meta.url).import("./subagent-builtin-extensions.ts");
  const settings = SettingsManager.create(dir, dir, { projectTrusted: false });
  const options = (providerExtensions) => subagentBuiltinExtensionOptions({ tools: ["read"], loadExtensions: false, providerExtensions }, dir, dir, settings);
  assert.deepEqual((await options([installed])).additionalExtensionPaths, [installed]);
  assert.deepEqual((await options([join(dir, "elsewhere.mjs")])).additionalExtensionPaths, []);

  // Pi Web's own agy: only while switched on, and also with `load_extensions` (pi does not resolve it).
  const { AGY_EXTENSION_PATH, setAgyEnabled } = await createJiti(import.meta.url).import("./agy.ts");
  const agy = (loadExtensions) => subagentBuiltinExtensionOptions({ tools: ["read"], loadExtensions, providerExtensions: [AGY_EXTENSION_PATH] }, dir, dir, settings);
  assert.deepEqual((await agy(false)).additionalExtensionPaths, []);
  setAgyEnabled(true, dir);
  assert.deepEqual((await agy(false)).additionalExtensionPaths, [AGY_EXTENSION_PATH]);
  assert.deepEqual((await agy(true)).additionalExtensionPaths, [AGY_EXTENSION_PATH]);
  // Snapshots name it by ref: a dev checkout and the npm install have different paths.
  assert.deepEqual((await agy(false)).providerExtensions, ["pi-web:agy"]);
  assert.deepEqual((await subagentBuiltinExtensionOptions({ tools: ["read"], loadExtensions: false, providerExtensions: ["pi-web:agy"] }, dir, dir, settings)).additionalExtensionPaths, [AGY_EXTENSION_PATH]);
  assert.deepEqual((await options([installed])).additionalExtensionPaths, [installed]);
});
