import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAgentSessionServices, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { AGY_EXTENSION_PATH, agyExtensionPaths, findAgyCli, isAgyEnabled, setAgyEnabled } = await jiti.import("./agy.ts");
const { providerExtensionPath, recordProviderExtensions } = await jiti.import("./provider-extensions.ts");

test("the built-in agy loads only while switched on and no pi-agy-acp package provides it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "agy-switch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settings = (packages, projectPackages) => {
    const manager = SettingsManager.inMemory({ packages });
    if (projectPackages) manager.getProjectSettings = () => ({ packages: projectPackages });
    return manager;
  };
  assert.equal(isAgyEnabled(dir), false, "off by default");
  assert.deepEqual(agyExtensionPaths(settings([]), dir), []);
  setAgyEnabled(true, dir);
  assert.deepEqual(agyExtensionPaths(settings([]), dir), [AGY_EXTENSION_PATH]);
  assert.deepEqual(agyExtensionPaths(settings(["git:github.com/zhudatou630/pi-agy-acp"]), dir), []);
  assert.deepEqual(agyExtensionPaths(settings([{ source: "/home/me/pi-agy-acp" }]), dir), []);
  assert.deepEqual(agyExtensionPaths(settings(["npm:pi-agy-acp@0.5.1"]), dir), []);
  assert.deepEqual(agyExtensionPaths(settings(["git:github.com/x/pi-agy-acp@v0.5.1"]), dir), []);
  // pi loads global and project packages both; a project list does not hide the global one.
  assert.deepEqual(agyExtensionPaths(settings(["git:github.com/x/pi-agy-acp"], ["npm:other"]), dir), []);
  assert.deepEqual(agyExtensionPaths(settings([], ["../pi-agy-acp"]), dir), []);
  assert.deepEqual(agyExtensionPaths(settings(["npm:pi-agy-acp-tools", "git:github.com/x/my-pi-agy-acp"]), dir), [AGY_EXTENSION_PATH]);
  setAgyEnabled(false, dir);
  assert.deepEqual(agyExtensionPaths(settings([]), dir), []);
});

test("the bundled extension loads by path, and registers antigravity without the CLI", async (t) => {
  assert.ok(existsSync(AGY_EXTENSION_PATH), AGY_EXTENSION_PATH);
  const dir = await mkdtemp(join(tmpdir(), "agy-load-"));
  const previous = { agentDir: process.env.PI_CODING_AGENT_DIR, bin: process.env.PI_AGY_BIN, path: process.env.PATH };
  process.env.PI_CODING_AGENT_DIR = dir;
  process.env.PI_AGY_BIN = join(dir, "missing-agy");
  process.env.PATH = "";
  t.after(async () => {
    for (const [key, value] of [["PI_CODING_AGENT_DIR", previous.agentDir], ["PI_AGY_BIN", previous.bin], ["PATH", previous.path]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const services = await createAgentSessionServices({
    cwd: dir, agentDir: dir, settingsManager: SettingsManager.inMemory(),
    resourceLoaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      additionalExtensionPaths: [AGY_EXTENSION_PATH], extensionsOverride: recordProviderExtensions,
    },
  });
  assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
  assert.ok(services.modelRuntime.getModels().some((model) => model.provider === "antigravity"));
  assert.equal(providerExtensionPath("antigravity"), AGY_EXTENSION_PATH);
});

test("findAgyCli finds agy.exe on Windows PATH and prefers it over a bare agy shim", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "agy-cli-"));
  const bin = join(dir, "bin");
  const exe = join(bin, "agy.exe");
  const bare = join(bin, "agy");
  await mkdir(bin);
  await writeFile(exe, "");
  await chmod(exe, 0o755);
  const previous = { home: process.env.PI_AGY_ACP_HOME, bin: process.env.PI_AGY_BIN, path: process.env.PATH };
  process.env.PI_AGY_ACP_HOME = join(dir, "home");
  delete process.env.PI_AGY_BIN;
  process.env.PATH = bin;
  t.after(async () => {
    for (const [key, value] of [["PI_AGY_ACP_HOME", previous.home], ["PI_AGY_BIN", previous.bin], ["PATH", previous.path]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  assert.equal(findAgyCli(dir, "win32"), exe);
  await writeFile(bare, "");
  await chmod(bare, 0o755);
  assert.equal(findAgyCli(dir, "win32"), exe, "Windows prefers agy.exe over an unextended shim in the same directory");
  assert.equal(findAgyCli(dir, "linux"), bare);
});
