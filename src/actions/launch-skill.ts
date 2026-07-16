import {
  action,
  SingletonAction,
  streamDeck,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type SendToPluginEvent,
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

type SkillInspectorMessage = {
  command?: string;
  codexPath?: string;
  workingDirectory?: string;
};

@action({ UUID: "com.thejasonhowell.codex-control.skill" })
export class LaunchSkillAction extends SingletonAction<LaunchSkillSettings> {
  constructor() {
    super();
    codexControl.on("change", () => {
      void this.refreshAll();
    });
  }

  override onWillAppear(ev: WillAppearEvent<LaunchSkillSettings>): void {
    this.register(ev.action.id, ev.payload.settings, ev.action);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<LaunchSkillSettings>): void {
    this.register(ev.action.id, ev.payload.settings, ev.action);
  }

  override onWillDisappear(ev: WillDisappearEvent<LaunchSkillSettings>): void {
    codexControl.unregisterSlot(ev.action.id);
  }

  override async onKeyDown(ev: KeyDownEvent<LaunchSkillSettings>): Promise<void> {
    codexControl.focusSlot(ev.action.id);
    try {
      const response = await codexControl.runSkill(
        ev.action.id,
        ev.payload.settings,
        ev.payload.settings.skillName ?? "",
        ev.payload.settings.skillPath ?? "",
        ev.payload.settings.prompt ?? "",
      );
      await optionallyCopy(response, ev.payload.settings.copyToClipboard);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[Codex Skill] ${message}`);
      await ev.action.showAlert();
    }
  }

  override async onSendToPlugin(
    ev: SendToPluginEvent<SkillInspectorMessage, LaunchSkillSettings>,
  ): Promise<void> {
    if (ev.payload.command !== "loadSkills") {
      return;
    }
    try {
      const settings = await ev.action.getSettings<LaunchSkillSettings>();
      const skills = await codexControl.listSkills(
        ev.payload.workingDirectory ?? settings.workingDirectory ?? "",
        ev.payload.codexPath ?? settings.codexPath,
      );
      await streamDeck.ui.sendToPropertyInspector({
        event: "skillsLoaded",
        skills,
      });
    } catch (error) {
      await streamDeck.ui.sendToPropertyInspector({
        event: "skillsError",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private register(
    slotId: string,
    settings: LaunchSkillSettings,
    actionInstance: WillAppearEvent<LaunchSkillSettings>["action"],
  ): void {
    codexControl.registerSlot(slotId, {
      settings: {
        ...settings,
        name: settings.name || settings.skillName || "SKILL",
      },
      persistEffort: async (reasoningEffort) => {
        const current = await actionInstance.getSettings<LaunchSkillSettings>();
        await actionInstance.setSettings({ ...current, reasoningEffort });
      },
      persistThreadId: async (threadId) => {
        const current = await actionInstance.getSettings<LaunchSkillSettings>();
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
}

export type LaunchSkillSettings = AgentSlotSettings & {
  copyToClipboard?: boolean;
  prompt?: string;
  reasoningEffort?: ReasoningEffort;
  skillName?: string;
  skillPath?: string;
};
