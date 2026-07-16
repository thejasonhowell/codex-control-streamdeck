import {
  action,
  SingletonAction,
  type DialDownEvent,
  type DialRotateEvent,
  type KeyDownEvent,
  type TouchTapEvent,
  type WillAppearEvent,
} from "@elgato/streamdeck";

import { codexControl } from "../shared/codex-control.js";
import { desktopCodex, effortLabel } from "../shared/desktop-codex.js";
import { controlImage } from "../shared/visuals.js";

@action({ UUID: "com.thejasonhowell.codex-control.reasoning" })
export class ReasoningControlAction extends SingletonAction {
  constructor() {
    super();
    codexControl.on("change", () => {
      void this.refreshAll();
    });
  }

  override onWillAppear(_ev: WillAppearEvent): void {
    void this.refreshAll();
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    try {
      const snapshot = codexControl.getControlSnapshot();
      if (snapshot.hasAgent) {
        await codexControl.cycleEffort();
      } else {
        await desktopCodex.cycleEffort();
      }
      await ev.action.showOk();
    } catch (error) {
      await this.showFailure(ev.action, error);
    } finally {
      await this.refreshAll();
    }
  }

  override async onDialDown(ev: DialDownEvent): Promise<void> {
    try {
      const snapshot = codexControl.getControlSnapshot();
      if (snapshot.hasAgent) {
        await codexControl.cycleEffort();
      } else {
        await desktopCodex.cycleEffort();
      }
    } catch (error) {
      await this.showFailure(ev.action, error);
    } finally {
      await this.refreshAll();
    }
  }

  override async onDialRotate(ev: DialRotateEvent): Promise<void> {
    try {
      const snapshot = codexControl.getControlSnapshot();
      if (snapshot.hasAgent) {
        await codexControl.adjustEffort(ev.payload.ticks);
      } else {
        await desktopCodex.adjustEffort(ev.payload.ticks);
      }
    } catch (error) {
      await this.showFailure(ev.action, error);
    } finally {
      await this.refreshAll();
    }
  }

  override async onTouchTap(ev: TouchTapEvent): Promise<void> {
    if (!ev.payload.hold) {
      await this.refreshAll();
      return;
    }
    try {
      const snapshot = codexControl.getControlSnapshot();
      if (snapshot.hasAgent) {
        await codexControl.resetEffort();
      } else {
        await desktopCodex.resetEffort();
      }
    } catch (error) {
      await this.showFailure(ev.action, error);
    } finally {
      await this.refreshAll();
    }
  }

  private async refreshAll(): Promise<void> {
    const snapshot = codexControl.getControlSnapshot();
    let effort = effortLabel(snapshot.effort);
    if (!snapshot.hasAgent) {
      try {
        effort = effortLabel(await desktopCodex.getActiveEffort());
      } catch {
        effort = "DESKTOP";
      }
    }
    const label = snapshot.focusedLabel?.toUpperCase() ?? "DESKTOP";
    const updates: Promise<void>[] = [];

    for (const visibleAction of this.actions) {
      if (visibleAction.isKey()) {
        updates.push(
          Promise.all([
            visibleAction.setImage(controlImage("reasoning", true)),
            visibleAction.setTitle(`EFFORT\n${effort}`),
          ]).then(() => undefined),
        );
      } else if (visibleAction.isDial()) {
        updates.push(
          Promise.all([
            visibleAction.setFeedback({
              icon: controlImage("reasoning", true),
              title: `Reasoning · ${label}`,
              value: effort,
            }),
            visibleAction.setTriggerDescription({
              push: "Cycle reasoning effort",
              rotate: "Adjust reasoning effort",
              touch: "Show reasoning effort",
              longTouch: "Reset reasoning to medium",
            }),
          ]).then(() => undefined),
        );
      }
    }
    await Promise.all(updates);
  }

  private async showFailure(actionInstance: KeyDownEvent["action"] | DialDownEvent["action"], error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Codex Reasoning] ${message}`);
    await actionInstance.showAlert();
  }
}
