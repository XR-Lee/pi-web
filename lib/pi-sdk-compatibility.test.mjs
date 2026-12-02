import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { importSdkFile } = await createJiti(import.meta.url).import("./builtin-extensions.ts");

test("installed pi SDK retains every private module/export used by Pi Web", async () => {
  for (const [file, functions] of Object.entries({
    "extensions/llama/provider.js": ["createLlamaProvider"],
    "core/mcp-servers.js": ["validateMcpServerConfig", "getMcpToolExposure"],
    "core/resolve-config-value.js": ["getConfigValueEnvVarNames", "isCommandConfigValue"],
    "core/auth-storage.js": ["FileAuthStorageBackend"],
    "extensions/mcp/runtime.js": ["createDefaultTransport", "McpServerConnection", "McpOAuthCredentialStore", "McpServerLog", "McpSignInCancelledError", "signInMcpServer"],
    "extensions/mcp/cli.js": ["runMcpCommand"],
    "extensions/mcp/config.js": ["loadMcpConfig"],
    "utils/json.js": ["stripJsonComments"],
    "core/bug-report.js": ["bugReportArchiveFileName", "collectBugReportMetadata", "collectBugReportDiagnostics", "writeBugReportArchive"],
    "core/bug-report-upload.js": ["uploadBugReport"],
    "core/crash-log.js": ["readCrashLog", "clearCrashLog"],
    "core/export-html/index.js": ["exportFromFile"],
    "core/agent-session.js": ["markRuntimeStreamFunction"],
  })) {
    const sdk = await importSdkFile(file);
    for (const name of functions) assert.equal(typeof sdk[name], "function", `${file}: ${name}`);
    if (file === "core/bug-report.js") assert.equal(typeof sdk.BUG_REPORT_CUSTOM_ENTRY_TYPE, "string");
  }
});

test("remembered efforts from separate runtimes merge instead of overwriting each other", async () => {
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const { rememberModelThinkingLevel } = await createJiti(import.meta.url).import("./startup-preferences.ts");
  const dir = await mkdtemp(join(tmpdir(), "pi-web-effort-"));
  try {
    // Both open before either writes, like two live sessions.
    const first = SettingsManager.create(dir, dir);
    const second = SettingsManager.create(dir, dir);
    assert.equal(typeof first.markModified, "function", "SettingsManager.markModified (private) is still there");
    rememberModelThinkingLevel(first, "p", "a", "low");
    await first.flush();
    rememberModelThinkingLevel(second, "p", "b", "high");
    await second.flush();
    const saved = JSON.parse(await readFile(join(dir, "settings.json"), "utf8"));
    assert.deepEqual(saved.modelThinkingLevels, { "p/a": "low", "p/b": "high" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
