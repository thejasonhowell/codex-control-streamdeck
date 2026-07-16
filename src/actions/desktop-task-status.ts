import {
  action,
  SingletonAction,
  type KeyDownEvent,
  type WillAppearEvent,
} from "@elgato/streamdeck";

import {
  desktopCodex,
  type DesktopTaskSnapshot,
} from "../shared/desktop-codex.js";
import {
  desktopTaskImage,
  desktopTaskTitle,
} from "../shared/visuals.js";

const REFRESH_INTERVAL_MS = 1_250;

@action({ UUID: "com.thejasonhowell.codex-control.desktop-status" })
export class DesktopTaskStatusAction extends SingletonAction {
  private pulse = false;
  private refreshing = false;

  constructor() {
    super();
    const timer = setInterval(() => {
      this.pulse = !this.pulse;
      void this.refreshAll();
    }, REFRESH_INTERVAL_MS);
    timer.unref();
  }

  override onWillAppear(_ev: WillAppearEvent): void {
    void this.refreshAll();
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    try {
      await desktopCodex.openApp();
      await ev.action.showOk();
    } catch (error) {
      console.error(
        `[Codex Desktop Status] ${error instanceof Error ? error.message : String(error)}`,
      );
      await ev.action.showAlert();
    } finally {
      await this.refreshAll();
    }
  }

  private async refreshAll(): Promise<void> {
    if (this.refreshing) {
      return;
    }
    const visibleKeys = [...this.actions].filter((visibleAction) =>
      visibleAction.isKey(),
    );
    if (visibleKeys.length === 0) {
      return;
    }

    this.refreshing = true;
    let snapshot: DesktopTaskSnapshot;
    try {
      snapshot = await desktopCodex.getActiveTaskStatus();
    } catch (error) {
      console.error(
        `[Codex Desktop Status] ${error instanceof Error ? error.message : String(error)}`,
      );
      snapshot = { state: "error", title: "CODEX" };
    }

    try {
      await Promise.all(
        visibleKeys.map((visibleAction) =>
          Promise.all([
            visibleAction.setImage(desktopTaskImage(snapshot.state, this.pulse)),
            visibleAction.setTitle(desktopTaskTitle(snapshot)),
          ]).then(() => undefined),
        ),
      );
    } finally {
      this.refreshing = false;
    }
  }
}
