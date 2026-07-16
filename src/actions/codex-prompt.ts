import {
  action,
  SingletonAction,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";

import { optionallyCopy } from "../shared/codex-runner.js";
import {
  codexControl,
  type AgentSlotSettings,
  type ReasoningEffort,
} from "../shared/codex-control.js";
import { agentStateImage, agentTitle } from "../shared/visuals.js";

@action({ UUID: "com.thejasonhowell.codex-control.ask" })
export class CodexPromptAction extends SingletonAction<CodexAgentSettings> {
  constructor() {
    super();
    codexControl.on("change", () => {
      void this.refreshAll();
    });
  }

  override onWillAppear(ev: WillAppearEvent<CodexAgentSettings>): void {
    this.register(ev.action.id, ev.payload.settings, ev.action);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<CodexAgentSettings>): void {
    this.register(ev.action.id, ev.payload.settings, ev.action);
  }

  override onWillDisappear(ev: WillDisappearEvent<CodexAgentSettings>): void {
    codexControl.unregisterSlot(ev.action.id);
  }

  override async onKeyDown(ev: KeyDownEvent<CodexAgentSettings>): Promise<void> {
    codexControl.focusSlot(ev.action.id);
    try {
      const response = await codexControl.runPrompt(
        ev.action.id,
        ev.payload.settings,
        ev.payload.settings.prompt ?? "",
      );
      await optionallyCopy(response, ev.payload.settings.copyToClipboard);
    } catch (error) {
      this.logError(error);
      await ev.action.showAlert();
    }
  }

  private register(
    slotId: string,
    settings: CodexAgentSettings,
    actionInstance: WillAppearEvent<CodexAgentSettings>["action"],
  ): void {
    codexControl.registerSlot(slotId, {
      settings,
      persistEffort: async (reasoningEffort) => {
        const current = await actionInstance.getSettings<CodexAgentSettings>();
        await actionInstance.setSettings({ ...current, reasoningEffort });
      },
      persistThreadId: async (threadId) => {
        const current = await actionInstance.getSettings<CodexAgentSettings>();
        await actionInstance.setSettings({ ...current, threadId });
      },
    });
    void this.refreshAll();
  }

  private async refreshAll(): Promise<void> {
    const updates: Promise<void>[] = [];
    for (const visibleAction of this.actions) {
      if (!visibleAction.isKey()) {
        continue;
      }
      const snapshot = codexControl.getSlotSnapshot(visibleAction.id);
      updates.push(
        Promise.all([
          visibleAction.setImage(agentStateImage(snapshot.state)),
          visibleAction.setTitle(agentTitle(snapshot.label, snapshot.state)),
        ]).then(() => undefined),
      );
    }
    await Promise.all(updates);
  }

  private logError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Codex Prompt] ${message}`);
  }
}

export type CodexAgentSettings = AgentSlotSettings & {
  copyToClipboard?: boolean;
  prompt?: string;
  reasoningEffort?: ReasoningEffort;
};
