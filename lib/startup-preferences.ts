import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";

/** Intent, not the stand-in's clamped model/effort; carried by a tool rebuild while startup is incomplete. */
export interface StartupSelection extends ExplicitStartupPreferences {
  defaultModel: { provider: string; modelId: string } | null;
  enabledModels: string[];
  persistStartupPreferences: boolean;
  allowInitialModelFallback: boolean;
}

export interface ExplicitStartupPreferences {
  model?: { provider: string; modelId: string };
  thinkingLevel?: ThinkingLevel;
}

export interface EffectiveStartupPreferences {
  model?: { provider: string; modelId: string };
  thinkingLevel: ThinkingLevel;
  supportsThinking: boolean;
}

/**
 * Remember `level` as this model's effort (pi's `modelThinkingLevels`, applied by setModel).
 * Every runtime has its own SettingsManager; pi's setter marks the whole map modified, so a
 * session with an older map would drop entries other sessions wrote. Marking only this key
 * first makes the locked write merge it into the file's current map.
 */
export function rememberModelThinkingLevel(settingsManager: SettingsManager, provider: string, modelId: string, level: ThinkingLevel): void {
  // shortcut: markModified is private in the SDK; lib/pi-sdk-compatibility.test.mjs fails if it goes away.
  (settingsManager as unknown as { markModified(field: string, nestedKey: string): void }).markModified("modelThinkingLevels", `${provider}/${modelId}`);
  settingsManager.setModelThinkingLevel(provider, modelId, level);
}

/**
 * Persist explicit browser selections without re-running AgentSession setters.
 *
 * The session constructor already records the effective model and thinking
 * level. Calling setModel()/setThinkingLevel() again would append duplicate
 * session entries and emit duplicate extension events.
 */
export async function persistExplicitStartupPreferences(
  settingsManager: SettingsManager,
  explicit: ExplicitStartupPreferences,
  effective: EffectiveStartupPreferences,
): Promise<{ modelDefaultChanged: boolean }> {
  if (!explicit.model && !explicit.thinkingLevel) {
    return { modelDefaultChanged: false };
  }

  let modelDefaultChanged = false;

  if (
    explicit.model
    && effective.model
    && explicit.model.provider === effective.model.provider
    && explicit.model.modelId === effective.model.modelId
  ) {
    settingsManager.setDefaultModelAndProvider(
      effective.model.provider,
      effective.model.modelId,
    );
    modelDefaultChanged = true;
  }

  // An explicit effort belongs to the model it was chosen for (the browser drops it when the
  // model changes); the global default stays as configured.
  if (explicit.thinkingLevel && effective.model && effective.supportsThinking) {
    rememberModelThinkingLevel(settingsManager, effective.model.provider, effective.model.modelId, effective.thinkingLevel);
  }

  await settingsManager.flush();
  return { modelDefaultChanged };
}
