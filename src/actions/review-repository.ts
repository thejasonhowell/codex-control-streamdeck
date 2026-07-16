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

@action({ UUID: "com.thejasonhowell.codex-control.review" })
export class ReviewRepositoryAction extends SingletonAction<LiveReviewSettings> {
  constructor() {
    super();
    codexControl.on("change", () => {
      void this.refreshAll();
    });
  }

  override onWillAppear(ev: WillAppearEvent<LiveReviewSettings>): void {
    this.register(ev.action.id, ev.payload.settings, ev.action);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<LiveReviewSettings>): void {
    this.register(ev.action.id, ev.payload.settings, ev.action);
  }

  override onWillDisappear(ev: WillDisappearEvent<LiveReviewSettings>): void {
    codexControl.unregisterSlot(ev.action.id);
  }

  override async onKeyDown(ev: KeyDownEvent<LiveReviewSettings>): Promise<void> {
    codexControl.focusSlot(ev.action.id);
    try {
      const response = await codexControl.runReview(
        ev.action.id,
        ev.payload.settings,
        ev.payload.settings.reviewInstructions,
      );
      await optionallyCopy(response, ev.payload.settings.copyToClipboard);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[Codex Review] ${message}`);
      await ev.action.showAlert();
    }
  }

  private register(
    slotId: string,
    settings: LiveReviewSettings,
    actionInstance: WillAppearEvent<LiveReviewSettings>["action"],
  ): void {
    codexControl.registerSlot(slotId, {
      settings: {
        ...settings,
        name: settings.name || "REVIEW",
        sandbox: "read-only",
      },
      persistEffort: async (reasoningEffort) => {
        const current = await actionInstance.getSettings<LiveReviewSettings>();
        await actionInstance.setSettings({ ...current, reasoningEffort });
      },
      persistThreadId: async (threadId) => {
        const current = await actionInstance.getSettings<LiveReviewSettings>();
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

export type LiveReviewSettings = AgentSlotSettings & {
  copyToClipboard?: boolean;
  reasoningEffort?: ReasoningEffort;
  reviewInstructions?: string;
};
