import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection, type Socket } from "node:net";

import type { ReasoningEffort } from "./codex-control.js";

type DesktopThreadState = {
  effort: ReasoningEffort;
  threadId: string;
};

type DesktopThreadMetadata = {
  rolloutPath: string;
  threadId: string;
  title: string;
};

export type DesktopTaskState =
  | "complete"
  | "error"
  | "idle"
  | "none"
  | "waiting"
  | "working";

export type DesktopTaskSnapshot = {
  state: DesktopTaskState;
  threadId?: string;
  title: string;
};

type IpcResponse = {
  error?: string;
  method?: string;
  requestId: string;
  result?: {
    clientId?: string;
  };
  resultType?: "error" | "success";
  type: "response";
};

type PendingIpcRequest = {
  reject: (error: Error) => void;
  resolve: (message: IpcResponse) => void;
  timeout: NodeJS.Timeout;
};

const APP_BUNDLE_ID = "com.openai.codex";
const DESKTOP_EFFORTS: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "ultra"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THREAD_ID_PATTERN = /(?:threadId=|["']threadId["']\s*:\s*["'])([0-9a-f-]{36})/gi;
const CACHE_MS = 2_000;
const ROLLOUT_TAIL_BYTES = 2 * 1024 * 1024;

function readableError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runProcess(executable: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      env: {
        ...process.env,
        PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
      },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout).toString("utf8").trim());
        return;
      }
      const detail = Buffer.concat(stderr).toString("utf8").trim();
      reject(new Error(detail || `${executable} exited with code ${code ?? "unknown"}.`));
    });
  });
}

async function runAppleScript(lines: string[]): Promise<void> {
  const args = lines.flatMap((line) => ["-e", line]);
  try {
    await runProcess("/usr/bin/osascript", args);
  } catch (error) {
    const detail = readableError(error);
    if (/not allowed to send keystrokes|assistive access|accessibility/i.test(detail)) {
      throw new Error(
        "Allow Stream Deck in System Settings → Privacy & Security → Accessibility, then try again.",
      );
    }
    throw new Error(`Could not control the Codex desktop app: ${detail}`);
  }
}

async function activateAndSend(scriptLine: string): Promise<void> {
  await runAppleScript([
    `tell application id "${APP_BUNDLE_ID}" to activate`,
    "delay 0.15",
    'tell application "System Events"',
    scriptLine,
    "end tell",
  ]);
}

function frame(message: object): Buffer {
  const json = Buffer.from(JSON.stringify(message), "utf8");
  const framed = Buffer.allocUnsafe(4 + json.length);
  framed.writeUInt32LE(json.length, 0);
  json.copy(framed, 4);
  return framed;
}

class DesktopIpcClient {
  private buffer = Buffer.alloc(0);
  private pending = new Map<string, PendingIpcRequest>();

  constructor(private readonly socket: Socket) {
    socket.on("data", (chunk: Buffer) => this.handleData(chunk));
    socket.on("error", (error) => this.rejectAll(error));
    socket.on("close", () => this.rejectAll(new Error("Codex desktop IPC disconnected.")));
  }

  close(): void {
    this.socket.destroy();
  }

  request(message: object, requestId: string, timeoutMs = 5_000): Promise<IpcResponse> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("Codex desktop did not respond in time."));
      }, timeoutMs);
      this.pending.set(requestId, { reject, resolve, timeout });
      this.socket.write(frame(message));
    });
  }

  private handleData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE(0);
      if (length <= 0 || length > 256 * 1024 * 1024) {
        this.rejectAll(new Error("Codex desktop sent an invalid IPC frame."));
        this.socket.destroy();
        return;
      }
      if (this.buffer.length < 4 + length) {
        return;
      }
      const payload = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      let message: IpcResponse;
      try {
        message = JSON.parse(payload.toString("utf8")) as IpcResponse;
      } catch {
        continue;
      }
      if (message.type !== "response") {
        continue;
      }
      const pending = this.pending.get(message.requestId);
      if (!pending) {
        continue;
      }
      this.pending.delete(message.requestId);
      clearTimeout(pending.timeout);
      pending.resolve(message);
    }
  }

  private rejectAll(error: Error): void {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(error);
      this.pending.delete(requestId);
    }
  }
}

function socketPath(): string {
  const uid = process.getuid?.();
  const fileName = uid === undefined ? "ipc.sock" : `ipc-${uid}.sock`;
  const candidates = [
    join("/private/tmp", "codex-ipc", fileName),
    join(tmpdir(), "codex-ipc", fileName),
  ];
  return candidates.find(existsSync) ?? candidates[0]!;
}

async function connectDesktopIpc(): Promise<DesktopIpcClient> {
  const socket = createConnection(socketPath());
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error("Codex desktop IPC is not available."));
    }, 2_500);
    socket.once("connect", () => {
      clearTimeout(timeout);
      resolve();
    });
    socket.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
  return new DesktopIpcClient(socket);
}

async function updateDesktopThreadEffort(threadId: string, effort: ReasoningEffort): Promise<void> {
  const client = await connectDesktopIpc();
  try {
    const initializeId = randomUUID();
    const initialized = await client.request(
      {
        method: "initialize",
        params: { clientType: "stream-deck-codex-control" },
        requestId: initializeId,
        sourceClientId: "initializing-client",
        type: "request",
        version: 0,
      },
      initializeId,
    );
    if (initialized.resultType !== "success" || !initialized.result?.clientId) {
      throw new Error(initialized.error || "Codex desktop IPC initialization failed.");
    }

    const requestId = randomUUID();
    const response = await client.request(
      {
        method: "thread-follower-update-thread-settings",
        params: {
          conversationId: threadId,
          threadSettings: { reasoningEffort: effort },
        },
        requestId,
        sourceClientId: initialized.result.clientId,
        timeoutMs: 5_000,
        type: "request",
        version: 1,
      },
      requestId,
      6_000,
    );
    if (response.resultType !== "success") {
      throw new Error(response.error || "Codex could not update the task effort.");
    }
  } finally {
    client.close();
  }
}

function localDateParts(date = new Date()): string[] {
  return [
    String(date.getFullYear()),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ];
}

async function readTail(filePath: string, maxBytes = 768 * 1024): Promise<string> {
  const details = await stat(filePath);
  const length = Math.min(details.size, maxBytes);
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, Math.max(0, details.size - length));
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

function lastThreadId(text: string): string | undefined {
  const primaryLines = text
    .split(/\r?\n/)
    .filter((line) => line.includes("rendererWindowAppearance=primary"));
  for (let index = primaryLines.length - 1; index >= 0; index -= 1) {
    const match = [...(primaryLines[index]?.matchAll(THREAD_ID_PATTERN) ?? [])].at(-1);
    if (match?.[1] && UUID_PATTERN.test(match[1])) {
      return match[1];
    }
  }

  let threadId: string | undefined;
  for (const match of text.matchAll(THREAD_ID_PATTERN)) {
    if (match[1] && UUID_PATTERN.test(match[1])) {
      threadId = match[1];
    }
  }
  return threadId;
}

async function threadIdFromDesktopLog(): Promise<string | undefined> {
  const logDirectory = join(
    homedir(),
    "Library",
    "Logs",
    "com.openai.codex",
    ...localDateParts(),
  );
  let names: string[];
  try {
    names = (await readdir(logDirectory)).filter(
      (name) => /^codex-desktop-.*-t0-.*\.log$/i.test(name),
    );
  } catch {
    return undefined;
  }
  const candidates = await Promise.all(
    names.map(async (name) => {
      const filePath = join(logDirectory, name);
      return { filePath, modifiedAt: (await stat(filePath)).mtimeMs };
    }),
  );
  candidates.sort((left, right) => right.modifiedAt - left.modifiedAt);
  for (const candidate of candidates.slice(0, 3)) {
    const threadId = lastThreadId(await readTail(candidate.filePath));
    if (threadId) {
      return threadId;
    }
  }
  return undefined;
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function sqliteValue(query: string): Promise<string | undefined> {
  const database = join(homedir(), ".codex", "state_5.sqlite");
  const output = await runProcess("/usr/bin/sqlite3", ["-noheader", database, query]);
  return output.trim() || undefined;
}

async function fallbackThreadId(): Promise<string | undefined> {
  return sqliteValue(
    "SELECT id FROM threads " +
      "WHERE archived = 0 AND source = 'vscode' AND thread_source = 'user' " +
      "ORDER BY updated_at_ms DESC, id DESC LIMIT 1;",
  );
}

function normalizeEffort(value: string | undefined): ReasoningEffort {
  switch (value?.trim().toLowerCase()) {
    case "none":
    case "minimal":
    case "low":
    case "medium":
    case "high":
    case "xhigh":
    case "ultra":
      return value.trim().toLowerCase() as ReasoningEffort;
    case "extra high":
    case "extra-high":
      return "xhigh";
    default:
      return "medium";
  }
}

async function readThreadState(threadId: string): Promise<DesktopThreadState> {
  if (!UUID_PATTERN.test(threadId)) {
    throw new Error("Codex desktop did not report a valid active task.");
  }
  const effort = await sqliteValue(
    `SELECT COALESCE(reasoning_effort, 'medium') FROM threads WHERE id = ${sqlString(threadId)} LIMIT 1;`,
  );
  return { effort: normalizeEffort(effort), threadId };
}

async function readThreadMetadata(threadId: string): Promise<DesktopThreadMetadata | undefined> {
  if (!UUID_PATTERN.test(threadId)) {
    return undefined;
  }
  const encoded = await sqliteValue(
    "SELECT json_object(" +
      "'threadId', id, " +
      "'title', title, " +
      "'rolloutPath', rollout_path" +
      `) FROM threads WHERE id = ${sqlString(threadId)} LIMIT 1;`,
  );
  if (!encoded) {
    return undefined;
  }
  try {
    const metadata = JSON.parse(encoded) as Partial<DesktopThreadMetadata>;
    if (
      metadata.threadId === threadId &&
      typeof metadata.title === "string" &&
      typeof metadata.rolloutPath === "string"
    ) {
      return metadata as DesktopThreadMetadata;
    }
  } catch {
    // Fall through to the unavailable status below.
  }
  return undefined;
}

type PendingRolloutCall = {
  arguments?: string;
  name?: string;
};

function requiresUserAction(call: PendingRolloutCall): boolean {
  if (
    call.name === "request_user_input" ||
    call.name === "request_plugin_install"
  ) {
    return true;
  }
  return (
    call.name === "exec_command" &&
    typeof call.arguments === "string" &&
    call.arguments.includes('"sandbox_permissions":"require_escalated"')
  );
}

export function deriveDesktopTaskState(rolloutTail: string): DesktopTaskState {
  let lifecycle: DesktopTaskState | undefined;
  const pendingCalls = new Map<string, PendingRolloutCall>();

  for (const line of rolloutTail.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    let record: {
      type?: string;
      payload?: {
        arguments?: string;
        call_id?: string;
        name?: string;
        reason?: string;
        type?: string;
      };
    };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      continue;
    }

    const payload = record.payload;
    if (record.type === "event_msg") {
      if (payload?.type === "task_started") {
        lifecycle = "working";
        pendingCalls.clear();
      } else if (payload?.type === "task_complete") {
        lifecycle = "complete";
        pendingCalls.clear();
      } else if (payload?.type === "turn_aborted") {
        lifecycle = payload.reason === "interrupted" ? "idle" : "error";
        pendingCalls.clear();
      }
      continue;
    }

    if (record.type !== "response_item" || !payload?.call_id) {
      continue;
    }
    if (payload.type === "function_call") {
      pendingCalls.set(payload.call_id, {
        arguments: payload.arguments,
        name: payload.name,
      });
    } else if (payload.type === "function_call_output") {
      pendingCalls.delete(payload.call_id);
    }
  }

  if (lifecycle === "working") {
    return [...pendingCalls.values()].some(requiresUserAction) ? "waiting" : "working";
  }
  return lifecycle ?? "idle";
}

async function readDesktopTaskSnapshot(
  metadata: DesktopThreadMetadata,
): Promise<DesktopTaskSnapshot> {
  let rolloutTail: string;
  try {
    rolloutTail = await readTail(metadata.rolloutPath, ROLLOUT_TAIL_BYTES);
  } catch {
    return {
      state: "idle",
      threadId: metadata.threadId,
      title: metadata.title,
    };
  }
  return {
    state: deriveDesktopTaskState(rolloutTail),
    threadId: metadata.threadId,
    title: metadata.title,
  };
}

export function effortLabel(effort: ReasoningEffort): string {
  switch (effort) {
    case "none":
      return "NONE";
    case "minimal":
      return "MIN";
    case "low":
      return "LIGHT";
    case "xhigh":
      return "EXTRA";
    default:
      return effort.toUpperCase();
  }
}

class DesktopCodexBridge {
  private cachedState: (DesktopThreadState & { cachedAt: number }) | undefined;

  async approveRequest(): Promise<void> {
    await activateAndSend("key code 36");
  }

  async declineRequest(): Promise<void> {
    await activateAndSend("key code 53");
  }

  async newTask(): Promise<void> {
    await activateAndSend('keystroke "n" using {command down}');
  }

  async openApp(): Promise<void> {
    await runProcess("/usr/bin/open", ["-b", APP_BUNDLE_ID]);
  }

  async getActiveEffort(): Promise<ReasoningEffort> {
    return (await this.activeState()).effort;
  }

  async getActiveTaskStatus(): Promise<DesktopTaskSnapshot> {
    const threadId =
      (await threadIdFromDesktopLog()) ??
      (await fallbackThreadId());
    if (!threadId) {
      return { state: "none", title: "CODEX" };
    }
    const metadata = await readThreadMetadata(threadId);
    if (!metadata) {
      return { state: "idle", threadId, title: "CODEX" };
    }
    return readDesktopTaskSnapshot(metadata);
  }

  async cycleEffort(step = 1): Promise<ReasoningEffort> {
    const state = await this.activeState(true);
    const current = DESKTOP_EFFORTS.indexOf(state.effort);
    const base = current >= 0 ? current : DESKTOP_EFFORTS.indexOf("medium");
    const next = (base + step + DESKTOP_EFFORTS.length) % DESKTOP_EFFORTS.length;
    return this.setEffort(state, DESKTOP_EFFORTS[next] ?? "medium");
  }

  async adjustEffort(ticks: number): Promise<ReasoningEffort> {
    const state = await this.activeState(true);
    const current = DESKTOP_EFFORTS.indexOf(state.effort);
    const base = current >= 0 ? current : DESKTOP_EFFORTS.indexOf("medium");
    const next = Math.min(
      DESKTOP_EFFORTS.length - 1,
      Math.max(0, base + Math.sign(ticks)),
    );
    return this.setEffort(state, DESKTOP_EFFORTS[next] ?? "medium");
  }

  async resetEffort(): Promise<ReasoningEffort> {
    return this.setEffort(await this.activeState(true), "medium");
  }

  private async activeState(forceRefresh = false): Promise<DesktopThreadState> {
    if (
      !forceRefresh &&
      this.cachedState &&
      Date.now() - this.cachedState.cachedAt < CACHE_MS
    ) {
      return this.cachedState;
    }
    const threadId = (await threadIdFromDesktopLog()) ?? (await fallbackThreadId());
    if (!threadId) {
      throw new Error("Open a Codex desktop task, then try again.");
    }
    const state = await readThreadState(threadId);
    this.cachedState = { ...state, cachedAt: Date.now() };
    return state;
  }

  private async setEffort(
    state: DesktopThreadState,
    effort: ReasoningEffort,
  ): Promise<ReasoningEffort> {
    try {
      await updateDesktopThreadEffort(state.threadId, effort);
    } catch (error) {
      throw new Error(
        `Could not update the active Codex task's effort: ${readableError(error)}`,
      );
    }
    this.cachedState = {
      cachedAt: Date.now(),
      effort,
      threadId: state.threadId,
    };
    return effort;
  }
}

export const desktopCodex = new DesktopCodexBridge();
