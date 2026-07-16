import { spawn } from "node:child_process";

import { action, SingletonAction, type KeyDownEvent } from "@elgato/streamdeck";

@action({ UUID: "com.thejasonhowell.codex-control.open" })
export class OpenCodexAction extends SingletonAction {
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("/usr/bin/open", ["-b", "com.openai.codex"], { shell: false });
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve() : reject(new Error("Could not open Codex."))));
    });
    await ev.action.setTitle("CODEX\nOPEN");
  }
}
