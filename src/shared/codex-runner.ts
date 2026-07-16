import { spawn } from "node:child_process";

async function copyToClipboard(text: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("/usr/bin/pbcopy", [], { shell: false });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error("Could not copy the Codex response.")),
    );
    child.stdin.end(text);
  });
}

export async function optionallyCopy(response: string, enabled: boolean | undefined): Promise<void> {
  if (enabled !== false && response.trim()) {
    await copyToClipboard(response);
  }
}
