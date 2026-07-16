import {
  action,
  SingletonAction,
  type KeyDownEvent,
  type WillAppearEvent,
} from "@elgato/streamdeck";

import { codexControl } from "../shared/codex-control.js";
import { desktopCodex } from "../shared/desktop-codex.js";
import { controlImage } from "../shared/visuals.js";

abstract class LiveControlAction extends SingletonAction {
  constructor() {
    super();
    codexControl.on("change", () => {
      void this.refreshAll();
    });
  }

  override onWillAppear(_ev: WillAppearEvent): void {
    void this.refreshAll();
  }

  protected abstract render(): Promise<void>;

  protected async refreshAll(): Promise<void> {
    await this.render();
  }

  protected async showFailure(action: KeyDownEvent["action"], error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Codex Control] ${message}`);
    await action.showAlert();
  }
}

@action({ UUID: "com.thejasonhowell.codex-control.approve" })
export class ApproveAction extends LiveControlAction {
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    try {
      const snapshot = codexControl.getControlSnapshot();
      if (snapshot.pendingApproval) {
        await codexControl.approvePending();
      } else {
        await desktopCodex.approveRequest();
      }
      await ev.action.showOk();
    } catch (error) {
      await this.showFailure(ev.action, error);
    } finally {
      await this.refreshAll();
    }
  }

  protected override async render(): Promise<void> {
    const snapshot = codexControl.getControlSnapshot();
    const updates: Promise<void>[] = [];
    for (const visibleAction of this.actions) {
      if (!visibleAction.isKey()) {
        continue;
      }
      updates.push(
        Promise.all([
          visibleAction.setImage(controlImage("approve", true)),
          visibleAction.setTitle(snapshot.pendingApproval ? "APPROVE\nAGENT" : "APPROVE\nDESKTOP"),
        ]).then(() => undefined),
      );
    }
    await Promise.all(updates);
  }
}

@action({ UUID: "com.thejasonhowell.codex-control.reject" })
export class RejectAction extends LiveControlAction {
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    try {
      const snapshot = codexControl.getControlSnapshot();
      if (snapshot.pendingApproval || snapshot.pendingInput) {
        await codexControl.rejectPending();
      } else {
        await desktopCodex.declineRequest();
      }
      await ev.action.showOk();
    } catch (error) {
      await this.showFailure(ev.action, error);
    } finally {
      await this.refreshAll();
    }
  }

  protected override async render(): Promise<void> {
    const snapshot = codexControl.getControlSnapshot();
    const agentRequest = snapshot.pendingApproval || snapshot.pendingInput;
    const updates: Promise<void>[] = [];
    for (const visibleAction of this.actions) {
      if (!visibleAction.isKey()) {
        continue;
      }
      updates.push(
        Promise.all([
          visibleAction.setImage(controlImage("reject", true)),
          visibleAction.setTitle(agentRequest ? "REJECT\nAGENT" : "REJECT\nDESKTOP"),
        ]).then(() => undefined),
      );
    }
    await Promise.all(updates);
  }
}

@action({ UUID: "com.thejasonhowell.codex-control.stop" })
export class StopTurnAction extends LiveControlAction {
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    try {
      await codexControl.stopActiveTurn();
      await ev.action.showOk();
    } catch (error) {
      await this.showFailure(ev.action, error);
    } finally {
      await this.refreshAll();
    }
  }

  protected override async render(): Promise<void> {
    const snapshot = codexControl.getControlSnapshot();
    const updates: Promise<void>[] = [];
    for (const visibleAction of this.actions) {
      if (!visibleAction.isKey()) {
        continue;
      }
      updates.push(
        Promise.all([
          visibleAction.setImage(controlImage("stop", snapshot.active)),
          visibleAction.setTitle(snapshot.active ? "STOP\nAGENT" : "STOP\n—"),
        ]).then(() => undefined),
      );
    }
    await Promise.all(updates);
  }
}

@action({ UUID: "com.thejasonhowell.codex-control.new-task" })
export class NewTaskAction extends LiveControlAction {
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    try {
      const snapshot = codexControl.getControlSnapshot();
      if (snapshot.hasAgent) {
        await codexControl.clearFocusedThread();
      } else {
        await desktopCodex.newTask();
      }
      await ev.action.showOk();
    } catch (error) {
      await this.showFailure(ev.action, error);
    } finally {
      await this.refreshAll();
    }
  }

  protected override async render(): Promise<void> {
    const snapshot = codexControl.getControlSnapshot();
    const updates: Promise<void>[] = [];
    for (const visibleAction of this.actions) {
      if (!visibleAction.isKey()) {
        continue;
      }
      updates.push(
        Promise.all([
          visibleAction.setImage(controlImage("new", true)),
          visibleAction.setTitle(snapshot.hasAgent ? "NEW\nAGENT TASK" : "NEW\nTASK"),
        ]).then(() => undefined),
      );
    }
    await Promise.all(updates);
  }
}

@action({ UUID: "com.thejasonhowell.codex-control.clipboard" })
export class ClipboardReplyAction extends LiveControlAction {
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    try {
      await codexControl.replyFromClipboard();
      await ev.action.showOk();
    } catch (error) {
      await this.showFailure(ev.action, error);
    } finally {
      await this.refreshAll();
    }
  }

  protected override async render(): Promise<void> {
    const snapshot = codexControl.getControlSnapshot();
    const enabled = snapshot.hasAgent || snapshot.pendingInput;
    const title = snapshot.pendingInput ? "REPLY\nCLIPBOARD" : enabled ? "SEND\nCLIPBOARD" : "CLIPBOARD\n—";
    const updates: Promise<void>[] = [];
    for (const visibleAction of this.actions) {
      if (!visibleAction.isKey()) {
        continue;
      }
      updates.push(
        Promise.all([
          visibleAction.setImage(controlImage("clipboard", enabled)),
          visibleAction.setTitle(title),
        ]).then(() => undefined),
      );
    }
    await Promise.all(updates);
  }
}
