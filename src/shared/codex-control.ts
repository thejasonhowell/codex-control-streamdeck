import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

import { appServerClient } from "./app-server-client.js";

export type SandboxMode = "read-only" | "workspace-write";
export type ReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "ultra";
export type AgentState =
  | "idle"
  | "thinking"
  | "responding"
  | "running"
  | "waiting"
  | "done"
  | "interrupted"
  | "error";

export type AgentSlotSettings = {
  codexPath?: string;
  continueThread?: boolean;
  name?: string;
  reasoningEffort?: ReasoningEffort;
  sandbox?: SandboxMode;
  threadId?: string;
  workingDirectory?: string;
};

export type AgentSlotRegistration = {
  persistEffort: (effort: ReasoningEffort) => Promise<void>;
  persistThreadId: (threadId: string | undefined) => Promise<void>;
  settings: AgentSlotSettings;
};

export type AgentSlotSnapshot = {
  effort: ReasoningEffort;
  error?: string;
  label: string;
  pendingApproval: boolean;
  pendingInput: boolean;
  state: AgentState;
  threadId?: string;
  turnId?: string;
};

export type ControlSnapshot = {
  active: boolean;
  effort: ReasoningEffort;
  focusedLabel?: string;
  hasAgent: boolean;
  pendingApproval: boolean;
  pendingInput: boolean;
};

export type SkillChoice = {
  description: string;
  enabled: boolean;
  name: string;
  path: string;
};

type JsonObject = Record<string, unknown>;
type RequestId = number | string;

type ProtocolMessage = {
  id?: RequestId;
  method?: string;
  params?: JsonObject;
};

type PendingServerRequest = {
  id: RequestId;
  kind: "commandApproval" | "fileApproval" | "legacyCommandApproval" | "legacyPatchApproval" | "permissionApproval" | "userInput";
  params: JsonObject;
};

type TurnResult = {
  status: "completed" | "failed" | "interrupted";
  text: string;
};

type TurnWaiter = {
  reject: (error: Error) => void;
  resolve: (result: TurnResult) => void;
};

type AgentSession = {
  activeItemCount: number;
  codexPath?: string;
  completedTurns: Map<string, TurnResult>;
  effort: ReasoningEffort;
  error?: string;
  label: string;
  lastMessage: string;
  loaded: boolean;
  pending: PendingServerRequest[];
  persistEffort?: (effort: ReasoningEffort) => Promise<void>;
  persistThreadId?: (threadId: string | undefined) => Promise<void>;
  sandbox: SandboxMode;
  settleTimer?: NodeJS.Timeout;
  slotId: string;
  state: AgentState;
  supportedEfforts: ReasoningEffort[];
  threadId?: string;
  turnBuffers: Map<string, string>;
  turnId?: string;
  updatedAt: number;
  waiters: Map<string, TurnWaiter>;
  workingDirectory?: string;
};

type ThreadStartResponse = {
  model: string;
  reasoningEffort?: ReasoningEffort | null;
  thread: {
    id: string;
  };
};

type TurnStartResponse = {
  turn: {
    id: string;
  };
};

type ReviewStartResponse = TurnStartResponse & {
  reviewThreadId: string;
};

type SkillsListResponse = {
  data: Array<{
    skills: Array<{
      description: string;
      enabled: boolean;
      name: string;
      path: string;
    }>;
  }>;
};

type ModelListResponse = {
  data: Array<{
    defaultReasoningEffort: ReasoningEffort;
    id: string;
    isDefault: boolean;
    model: string;
    supportedReasoningEfforts: Array<{
      reasoningEffort: ReasoningEffort;
    }>;
  }>;
};

const DEFAULT_EFFORT: ReasoningEffort = "medium";
const EFFORTS: ReasoningEffort[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "ultra",
];
const SAFE_EFFORTS: ReasoningEffort[] = ["low", "medium", "high", "xhigh"];
const RESULT_DISPLAY_MS = 5_000;

function clean(value: string | undefined): string {
  return value?.trim() ?? "";
}

function readableError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  const compact = detail.replace(/\s+/g, " ").trim();
  return compact.length > 180 ? `${compact.slice(0, 177)}…` : compact || "Codex could not complete the action.";
}

function isActiveState(state: AgentState): boolean {
  return state === "thinking" || state === "responding" || state === "running" || state === "waiting";
}

function nearestEffort(requested: ReasoningEffort, supported: ReasoningEffort[]): ReasoningEffort {
  if (supported.includes(requested)) {
    return requested;
  }
  const requestedIndex = Math.max(0, EFFORTS.indexOf(requested));
  return (
    [...supported].sort((left, right) => {
      const leftIndex = EFFORTS.indexOf(left);
      const rightIndex = EFFORTS.indexOf(right);
      const distance = Math.abs(leftIndex - requestedIndex) - Math.abs(rightIndex - requestedIndex);
      return distance || rightIndex - leftIndex;
    })[0] ?? DEFAULT_EFFORT
  );
}

function sandboxPolicy(mode: SandboxMode, workingDirectory: string): JsonObject {
  if (mode === "workspace-write") {
    return {
      type: "workspaceWrite",
      writableRoots: [workingDirectory],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    };
  }
  return {
    type: "readOnly",
    networkAccess: false,
  };
}

async function requireDirectory(path: string): Promise<void> {
  try {
    await access(path, constants.R_OK | constants.X_OK);
  } catch {
    throw new Error("Choose a readable working folder in the action settings.");
  }
}

async function readClipboard(): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/pbpaste", [], { shell: false });
    let text = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      text += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error("Could not read the clipboard."));
        return;
      }
      const value = text.trim();
      if (!value) {
        reject(new Error("The clipboard is empty."));
        return;
      }
      resolve(value);
    });
  });
}

export class CodexControlManager extends EventEmitter {
  private focusedSlotId: string | undefined;
  private sessions = new Map<string, AgentSession>();
  private threadToSlot = new Map<string, string>();

  constructor() {
    super();
    appServerClient.on("notification", (message: ProtocolMessage) => this.handleNotification(message));
    appServerClient.on("serverRequest", (message: ProtocolMessage) => this.handleServerRequest(message));
    appServerClient.on("disconnect", (error: Error) => this.handleDisconnect(error));
    appServerClient.on("connectionState", () => this.emitChange());
  }

  registerSlot(slotId: string, registration: AgentSlotRegistration): void {
    const settings = registration.settings;
    const existing = this.sessions.get(slotId);
    const previousThreadId = existing?.threadId;
    const threadId = clean(settings.threadId) || undefined;
    const session: AgentSession =
      existing ??
      {
        activeItemCount: 0,
        completedTurns: new Map(),
        effort: nearestEffort(settings.reasoningEffort ?? DEFAULT_EFFORT, SAFE_EFFORTS),
        label: clean(settings.name) || "AGENT",
        lastMessage: "",
        loaded: false,
        pending: [],
        sandbox: settings.sandbox === "workspace-write" ? "workspace-write" : "read-only",
        slotId,
        state: "idle",
        supportedEfforts: [...SAFE_EFFORTS],
        turnBuffers: new Map(),
        updatedAt: Date.now(),
        waiters: new Map(),
      };

    session.codexPath = clean(settings.codexPath) || undefined;
    session.effort = nearestEffort(
      settings.reasoningEffort ?? session.effort ?? DEFAULT_EFFORT,
      session.supportedEfforts,
    );
    session.label = clean(settings.name) || session.label || "AGENT";
    session.persistEffort = registration.persistEffort;
    session.persistThreadId = registration.persistThreadId;
    session.sandbox = settings.sandbox === "workspace-write" ? "workspace-write" : "read-only";
    session.workingDirectory = clean(settings.workingDirectory) || undefined;
    session.threadId = threadId;
    this.sessions.set(slotId, session);

    if (previousThreadId && previousThreadId !== threadId) {
      this.threadToSlot.delete(previousThreadId);
    }
    if (previousThreadId !== threadId) {
      session.loaded = false;
    }
    if (threadId) {
      this.threadToSlot.set(threadId, slotId);
      if (previousThreadId !== threadId || !session.loaded) {
        void this.resumeSession(session);
      }
    }
    if (!this.focusedSlotId) {
      this.focusedSlotId = slotId;
    }
    this.emitChange();
  }

  unregisterSlot(slotId: string): void {
    const session = this.sessions.get(slotId);
    if (!session) {
      return;
    }
    session.persistEffort = undefined;
    session.persistThreadId = undefined;
  }

  focusSlot(slotId: string): void {
    if (!this.sessions.has(slotId)) {
      return;
    }
    this.focusedSlotId = slotId;
    const session = this.sessions.get(slotId);
    if (session) {
      session.updatedAt = Date.now();
    }
    this.emitChange();
  }

  getSlotSnapshot(slotId: string): AgentSlotSnapshot {
    const session = this.sessions.get(slotId);
    if (!session) {
      return {
        effort: DEFAULT_EFFORT,
        label: "AGENT",
        pendingApproval: false,
        pendingInput: false,
        state: "idle",
      };
    }
    return {
      effort: session.effort,
      error: session.error,
      label: session.label,
      pendingApproval: session.pending.some((request) => request.kind !== "userInput"),
      pendingInput: session.pending.some((request) => request.kind === "userInput"),
      state: session.state,
      threadId: session.threadId,
      turnId: session.turnId,
    };
  }

  getControlSnapshot(): ControlSnapshot {
    const focused = this.getFocusedOrRecentSession();
    return {
      active: focused ? isActiveState(focused.state) : false,
      effort: focused?.effort ?? DEFAULT_EFFORT,
      focusedLabel: focused?.label,
      hasAgent: focused !== undefined,
      pendingApproval: this.findSessionWithPending("approval") !== undefined,
      pendingInput: this.findSessionWithPending("input") !== undefined,
    };
  }

  async runPrompt(slotId: string, settings: AgentSlotSettings, prompt: string): Promise<string> {
    const text = clean(prompt);
    if (!text) {
      throw new Error("Add a prompt in the action settings.");
    }
    const session = this.requireSession(slotId);
    this.applySettings(session, settings);
    const workingDirectory = await this.requireWorkingDirectory(session);
    this.focusSlot(slotId);
    this.requireIdle(session);

    if (settings.continueThread === false && session.threadId) {
      await this.clearSession(session);
    }

    await appServerClient.ensureConnected(session.codexPath);
    await this.ensureThread(session, workingDirectory);
    this.beginTurn(session);

    try {
      const response = await appServerClient.request<TurnStartResponse>("turn/start", {
        threadId: session.threadId,
        input: [{ type: "text", text }],
        cwd: workingDirectory,
        runtimeWorkspaceRoots: [workingDirectory],
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: sandboxPolicy(session.sandbox, workingDirectory),
        effort: session.effort,
      });
      session.turnId = response.turn.id;
      session.turnBuffers.set(response.turn.id, "");
      this.touch(session);
      return this.completedText(session, await this.waitForTurn(session, response.turn.id));
    } catch (error) {
      this.failSession(session, error);
      throw error;
    }
  }

  async runSkill(
    slotId: string,
    settings: AgentSlotSettings,
    skillName: string,
    skillPath: string,
    prompt: string,
  ): Promise<string> {
    const name = clean(skillName);
    const path = clean(skillPath);
    if (!name || !path) {
      throw new Error("Choose a Codex skill in the action settings.");
    }

    const session = this.requireSession(slotId);
    this.applySettings(session, settings);
    const workingDirectory = await this.requireWorkingDirectory(session);
    this.focusSlot(slotId);
    this.requireIdle(session);

    if (settings.continueThread === false && session.threadId) {
      await this.clearSession(session);
    }

    await appServerClient.ensureConnected(session.codexPath);
    await this.ensureThread(session, workingDirectory);
    this.beginTurn(session);

    const instruction = clean(prompt) || "Run this skill for the current workspace.";
    try {
      const response = await appServerClient.request<TurnStartResponse>("turn/start", {
        threadId: session.threadId,
        input: [
          { type: "text", text: `$${name} ${instruction}` },
          { type: "skill", name, path },
        ],
        cwd: workingDirectory,
        runtimeWorkspaceRoots: [workingDirectory],
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: sandboxPolicy(session.sandbox, workingDirectory),
        effort: session.effort,
      });
      session.turnId = response.turn.id;
      session.turnBuffers.set(response.turn.id, "");
      this.touch(session);
      return this.completedText(session, await this.waitForTurn(session, response.turn.id));
    } catch (error) {
      this.failSession(session, error);
      throw error;
    }
  }

  async runReview(slotId: string, settings: AgentSlotSettings, instructions?: string): Promise<string> {
    const session = this.requireSession(slotId);
    this.applySettings(session, settings);
    session.sandbox = "read-only";
    const workingDirectory = await this.requireWorkingDirectory(session);
    this.focusSlot(slotId);
    this.requireIdle(session);

    if (settings.continueThread === false && session.threadId) {
      await this.clearSession(session);
    }

    await appServerClient.ensureConnected(session.codexPath);
    await this.ensureThread(session, workingDirectory);
    this.beginTurn(session);

    const focus = clean(instructions);
    try {
      const response = await appServerClient.request<ReviewStartResponse>("review/start", {
        threadId: session.threadId,
        delivery: "inline",
        target: focus
          ? {
              type: "custom",
              instructions: `Review the uncommitted changes in this repository. ${focus}`,
            }
          : { type: "uncommittedChanges" },
      });
      session.turnId = response.turn.id;
      session.turnBuffers.set(response.turn.id, "");
      this.touch(session);
      return this.completedText(session, await this.waitForTurn(session, response.turn.id));
    } catch (error) {
      this.failSession(session, error);
      throw error;
    }
  }

  async listSkills(workingDirectory: string, codexPath?: string): Promise<SkillChoice[]> {
    const cwd = clean(workingDirectory);
    if (!cwd) {
      throw new Error("Enter a working folder before loading skills.");
    }
    await requireDirectory(cwd);
    await appServerClient.ensureConnected(codexPath);
    const response = await appServerClient.request<SkillsListResponse>("skills/list", {
      cwds: [cwd],
      forceReload: true,
    });
    return response.data
      .flatMap((entry) => entry.skills)
      .map((skill) => ({
        description: skill.description,
        enabled: skill.enabled,
        name: skill.name,
        path: skill.path,
      }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  async approvePending(): Promise<string> {
    const session = this.findSessionWithPending("approval");
    if (!session) {
      throw new Error("No Codex approval is waiting.");
    }
    this.focusSlot(session.slotId);
    const request = session.pending.find((item) => item.kind !== "userInput");
    if (!request) {
      throw new Error("No Codex approval is waiting.");
    }

    switch (request.kind) {
      case "commandApproval":
      case "fileApproval":
        appServerClient.respond(request.id, { decision: "accept" });
        break;
      case "legacyCommandApproval":
      case "legacyPatchApproval":
        appServerClient.respond(request.id, { decision: "approved" });
        break;
      case "permissionApproval": {
        const requested = request.params.permissions as
          | {
              fileSystem?: unknown;
              network?: unknown;
            }
          | undefined;
        appServerClient.respond(request.id, {
          permissions: {
            ...(requested?.network ? { network: requested.network } : {}),
            ...(requested?.fileSystem ? { fileSystem: requested.fileSystem } : {}),
          },
          scope: "turn",
        });
        break;
      }
      default:
        throw new Error("This Codex request cannot be approved from this key.");
    }

    session.pending = session.pending.filter((item) => item.id !== request.id);
    session.state = "running";
    this.touch(session);
    return session.label;
  }

  async rejectPending(): Promise<string> {
    const session = this.findSessionWithPending("any");
    if (!session) {
      throw new Error("No Codex request is waiting.");
    }
    this.focusSlot(session.slotId);
    const request = session.pending[0];
    if (!request) {
      throw new Error("No Codex request is waiting.");
    }

    switch (request.kind) {
      case "commandApproval":
      case "fileApproval":
        appServerClient.respond(request.id, { decision: "decline" });
        break;
      case "legacyCommandApproval":
      case "legacyPatchApproval":
        appServerClient.respond(request.id, { decision: "denied" });
        break;
      case "permissionApproval":
        appServerClient.respond(request.id, { permissions: {}, scope: "turn" });
        break;
      case "userInput":
        appServerClient.respond(request.id, { answers: {} });
        break;
    }

    session.pending = session.pending.filter((item) => item.id !== request.id);
    session.state = "running";
    this.touch(session);
    return session.label;
  }

  async replyFromClipboard(): Promise<string> {
    const text = await readClipboard();
    const waiting = this.findSessionWithPending("input");
    if (waiting) {
      const request = waiting.pending.find((item) => item.kind === "userInput");
      if (!request) {
        throw new Error("No Codex input request is waiting.");
      }
      const questions = Array.isArray(request.params.questions) ? request.params.questions : [];
      const answers: Record<string, { answers: string[] }> = {};
      for (const question of questions) {
        if (
          typeof question === "object" &&
          question !== null &&
          "id" in question &&
          typeof question.id === "string"
        ) {
          answers[question.id] = { answers: [text] };
        }
      }
      appServerClient.respond(request.id, { answers });
      waiting.pending = waiting.pending.filter((item) => item.id !== request.id);
      waiting.state = "running";
      this.focusSlot(waiting.slotId);
      this.touch(waiting);
      return waiting.label;
    }

    const session = this.getFocusedOrRecentSession();
    if (!session) {
      throw new Error("Press a Codex Agent key first.");
    }
    if (session.turnId && isActiveState(session.state)) {
      await appServerClient.request("turn/steer", {
        threadId: session.threadId,
        expectedTurnId: session.turnId,
        input: [{ type: "text", text }],
      });
      return session.label;
    }

    return this.runPrompt(session.slotId, this.settingsFor(session), text).then(() => session.label);
  }

  async stopActiveTurn(): Promise<string> {
    const session = this.getActiveTarget();
    if (!session?.threadId || !session.turnId) {
      throw new Error("No Codex turn is running.");
    }
    this.focusSlot(session.slotId);
    await appServerClient.request("turn/interrupt", {
      threadId: session.threadId,
      turnId: session.turnId,
    });
    return session.label;
  }

  async clearFocusedThread(): Promise<string> {
    const session = this.getFocusedOrRecentSession();
    if (!session) {
      throw new Error("Press a Codex Agent key first.");
    }
    if (isActiveState(session.state)) {
      throw new Error("Stop the active Codex turn before starting a new task.");
    }
    const label = session.label;
    await this.clearSession(session);
    return label;
  }

  async cycleEffort(step = 1): Promise<ReasoningEffort> {
    const session = this.getFocusedOrRecentSession();
    if (!session) {
      throw new Error("Press a Codex Agent key first.");
    }
    const efforts = session.supportedEfforts.length ? session.supportedEfforts : SAFE_EFFORTS;
    const current = Math.max(0, efforts.indexOf(session.effort));
    const next = efforts[(current + step + efforts.length) % efforts.length] ?? DEFAULT_EFFORT;
    return this.setEffort(session, next);
  }

  async adjustEffort(ticks: number): Promise<ReasoningEffort> {
    const session = this.getFocusedOrRecentSession();
    if (!session) {
      throw new Error("Press a Codex Agent key first.");
    }
    const efforts = session.supportedEfforts.length ? session.supportedEfforts : SAFE_EFFORTS;
    const current = Math.max(0, efforts.indexOf(session.effort));
    const nextIndex = Math.min(efforts.length - 1, Math.max(0, current + Math.sign(ticks)));
    return this.setEffort(session, efforts[nextIndex] ?? DEFAULT_EFFORT);
  }

  async resetEffort(): Promise<ReasoningEffort> {
    const session = this.getFocusedOrRecentSession();
    if (!session) {
      throw new Error("Press a Codex Agent key first.");
    }
    return this.setEffort(session, DEFAULT_EFFORT);
  }

  private applySettings(session: AgentSession, settings: AgentSlotSettings): void {
    session.codexPath = clean(settings.codexPath) || session.codexPath;
    session.effort = nearestEffort(
      settings.reasoningEffort ?? session.effort ?? DEFAULT_EFFORT,
      session.supportedEfforts,
    );
    session.label = clean(settings.name) || session.label || "AGENT";
    session.sandbox = settings.sandbox === "workspace-write" ? "workspace-write" : "read-only";
    session.workingDirectory = clean(settings.workingDirectory) || session.workingDirectory;
  }

  private beginTurn(session: AgentSession): void {
    if (session.settleTimer) {
      clearTimeout(session.settleTimer);
      session.settleTimer = undefined;
    }
    session.activeItemCount = 0;
    session.error = undefined;
    session.lastMessage = "";
    session.pending = [];
    session.state = "thinking";
    this.touch(session);
  }

  private async clearSession(session: AgentSession): Promise<void> {
    const oldThreadId = session.threadId;
    if (oldThreadId) {
      this.threadToSlot.delete(oldThreadId);
      if (appServerClient.connectionState === "connected") {
        void appServerClient.request("thread/unsubscribe", { threadId: oldThreadId }).catch(() => undefined);
      }
    }
    session.threadId = undefined;
    session.loaded = false;
    session.turnId = undefined;
    session.pending = [];
    session.state = "idle";
    session.error = undefined;
    session.lastMessage = "";
    await session.persistThreadId?.(undefined);
    this.touch(session);
  }

  private completedText(session: AgentSession, result: TurnResult): string {
    if (result.status === "failed") {
      throw new Error(session.error || "Codex could not complete the turn.");
    }
    return result.text;
  }

  private async ensureThread(session: AgentSession, workingDirectory: string): Promise<void> {
    if (session.threadId) {
      if (!session.loaded) {
        await this.resumeSession(session);
      }
      if (!session.loaded && session.state === "error") {
        throw new Error(session.error || "Could not resume the Codex task.");
      }
    }
    if (session.threadId) {
      this.threadToSlot.set(session.threadId, session.slotId);
      return;
    }

    const response = await appServerClient.request<ThreadStartResponse>("thread/start", {
      cwd: workingDirectory,
      runtimeWorkspaceRoots: [workingDirectory],
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandbox: session.sandbox,
      sessionStartSource: "startup",
      threadSource: "user",
      experimentalRawEvents: false,
      persistExtendedHistory: false,
    });

    session.threadId = response.thread.id;
    session.loaded = true;
    this.threadToSlot.set(response.thread.id, session.slotId);
    await this.configureThreadEffort(session, response.model, response.reasoningEffort);
    await session.persistThreadId?.(response.thread.id);
    this.touch(session);
  }

  private failSession(session: AgentSession, error: unknown): void {
    session.error = readableError(error);
    session.state = "error";
    session.turnId = undefined;
    this.touch(session);
    this.scheduleIdle(session);
  }

  private findSessionWithPending(kind: "any" | "approval" | "input"): AgentSession | undefined {
    const focused = this.focusedSlotId ? this.sessions.get(this.focusedSlotId) : undefined;
    const matches = (session: AgentSession): boolean => {
      if (kind === "any") {
        return session.pending.length > 0;
      }
      if (kind === "input") {
        return session.pending.some((request) => request.kind === "userInput");
      }
      return session.pending.some((request) => request.kind !== "userInput");
    };
    if (focused && matches(focused)) {
      return focused;
    }
    return [...this.sessions.values()]
      .filter(matches)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
  }

  private getActiveTarget(): AgentSession | undefined {
    const focused = this.focusedSlotId ? this.sessions.get(this.focusedSlotId) : undefined;
    if (focused && isActiveState(focused.state)) {
      return focused;
    }
    return [...this.sessions.values()]
      .filter((session) => isActiveState(session.state))
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
  }

  private getFocusedOrRecentSession(): AgentSession | undefined {
    if (this.focusedSlotId) {
      const focused = this.sessions.get(this.focusedSlotId);
      if (focused) {
        return focused;
      }
    }
    return [...this.sessions.values()].sort((left, right) => right.updatedAt - left.updatedAt)[0];
  }

  private handleDisconnect(error: Error): void {
    for (const session of this.sessions.values()) {
      session.loaded = false;
      if (isActiveState(session.state)) {
        for (const waiter of session.waiters.values()) {
          waiter.reject(error);
        }
        session.waiters.clear();
        this.failSession(session, error);
      }
    }
    this.emitChange();
  }

  private handleNotification(message: ProtocolMessage): void {
    const method = message.method;
    const params = message.params ?? {};
    const threadId = typeof params.threadId === "string" ? params.threadId : undefined;
    const session = threadId ? this.getSessionByThread(threadId) : undefined;

    switch (method) {
      case "thread/status/changed": {
        if (!session) {
          return;
        }
        const status = params.status as
          | {
              activeFlags?: string[];
              type?: string;
            }
          | undefined;
        const flags = status?.activeFlags ?? [];
        if (flags.includes("waitingOnApproval") || flags.includes("waitingOnUserInput")) {
          session.state = "waiting";
        } else if (status?.type === "active" && !isActiveState(session.state)) {
          session.state = "thinking";
        } else if (status?.type === "systemError") {
          session.state = "error";
          session.error = "Codex reported a system error.";
        } else if (status?.type === "idle" && !["done", "error", "interrupted"].includes(session.state)) {
          session.state = "idle";
        }
        this.touch(session);
        return;
      }
      case "turn/started": {
        if (!session) {
          return;
        }
        const turn = params.turn as { id?: string } | undefined;
        if (turn?.id) {
          session.turnId = turn.id;
          session.turnBuffers.set(turn.id, "");
        }
        session.state = "thinking";
        this.touch(session);
        return;
      }
      case "item/started": {
        if (!session) {
          return;
        }
        const item = params.item as { type?: string } | undefined;
        session.activeItemCount += 1;
        session.state =
          item?.type === "commandExecution" ||
          item?.type === "fileChange" ||
          item?.type === "mcpToolCall" ||
          item?.type === "dynamicToolCall" ||
          item?.type === "webSearch" ||
          item?.type === "collabAgentToolCall"
            ? "running"
            : item?.type === "agentMessage"
              ? "responding"
              : "thinking";
        this.touch(session);
        return;
      }
      case "item/agentMessage/delta": {
        if (!session) {
          return;
        }
        const turnIdValue = typeof params.turnId === "string" ? params.turnId : session.turnId;
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (turnIdValue && delta) {
          session.turnBuffers.set(turnIdValue, `${session.turnBuffers.get(turnIdValue) ?? ""}${delta}`);
        }
        session.state = "responding";
        this.touch(session);
        return;
      }
      case "item/completed": {
        if (!session) {
          return;
        }
        const item = params.item as
          | {
              review?: string;
              text?: string;
              type?: string;
            }
          | undefined;
        const turnIdValue = typeof params.turnId === "string" ? params.turnId : session.turnId;
        if (item?.type === "agentMessage" && item.text) {
          session.lastMessage = item.text;
          if (turnIdValue) {
            session.turnBuffers.set(turnIdValue, item.text);
          }
        } else if (item?.type === "exitedReviewMode" && item.review) {
          session.lastMessage = item.review;
          if (turnIdValue) {
            session.turnBuffers.set(turnIdValue, item.review);
          }
        }
        session.activeItemCount = Math.max(0, session.activeItemCount - 1);
        if (isActiveState(session.state) && session.pending.length === 0) {
          session.state = "thinking";
        }
        this.touch(session);
        return;
      }
      case "turn/completed": {
        if (!session) {
          return;
        }
        const turn = params.turn as
          | {
              error?: { message?: string } | null;
              id?: string;
              status?: "completed" | "failed" | "interrupted";
            }
          | undefined;
        if (!turn?.id || !turn.status) {
          return;
        }
        const text = (session.turnBuffers.get(turn.id) ?? session.lastMessage).trim();
        const result: TurnResult = {
          status: turn.status,
          text,
        };
        session.completedTurns.set(turn.id, result);
        session.turnId = undefined;
        session.pending = [];
        session.activeItemCount = 0;
        session.error = turn.error?.message;
        session.state =
          turn.status === "completed" ? "done" : turn.status === "interrupted" ? "interrupted" : "error";
        const waiter = session.waiters.get(turn.id);
        if (waiter) {
          session.waiters.delete(turn.id);
          session.completedTurns.delete(turn.id);
          waiter.resolve(result);
        }
        this.touch(session);
        this.scheduleIdle(session);
        return;
      }
      case "thread/settings/updated": {
        if (!session) {
          return;
        }
        const threadSettings = params.threadSettings as { effort?: ReasoningEffort | null } | undefined;
        if (threadSettings?.effort) {
          session.effort = threadSettings.effort;
          void session.persistEffort?.(threadSettings.effort);
        }
        this.touch(session);
        return;
      }
      case "serverRequest/resolved": {
        const requestId = params.requestId;
        if (requestId === undefined) {
          return;
        }
        for (const candidate of this.sessions.values()) {
          const before = candidate.pending.length;
          candidate.pending = candidate.pending.filter((request) => request.id !== requestId);
          if (candidate.pending.length !== before) {
            if (candidate.pending.length === 0 && candidate.turnId) {
              candidate.state = "running";
            }
            this.touch(candidate);
          }
        }
        return;
      }
      case "error": {
        if (session) {
          this.failSession(session, params.message ?? "Codex reported an error.");
        }
      }
    }
  }

  private handleServerRequest(message: ProtocolMessage): void {
    if (message.id === undefined || !message.method) {
      return;
    }
    const params = message.params ?? {};
    const threadId =
      typeof params.threadId === "string"
        ? params.threadId
        : typeof params.conversationId === "string"
          ? params.conversationId
          : undefined;
    const session = threadId ? this.getSessionByThread(threadId) : undefined;
    if (!session) {
      appServerClient.respondError(message.id, -32602, "No Stream Deck agent is associated with this Codex request.");
      return;
    }

    const kinds: Record<string, PendingServerRequest["kind"]> = {
      "item/commandExecution/requestApproval": "commandApproval",
      "item/fileChange/requestApproval": "fileApproval",
      "item/permissions/requestApproval": "permissionApproval",
      "item/tool/requestUserInput": "userInput",
      applyPatchApproval: "legacyPatchApproval",
      execCommandApproval: "legacyCommandApproval",
    };
    const kind = kinds[message.method];
    if (!kind) {
      appServerClient.respondError(
        message.id,
        -32601,
        `Codex Control cannot handle ${message.method}; open Codex for this interaction.`,
      );
      return;
    }

    session.pending.push({
      id: message.id,
      kind,
      params,
    });
    session.state = "waiting";
    this.focusedSlotId = session.slotId;
    this.touch(session);
  }

  private getSessionByThread(threadId: string): AgentSession | undefined {
    const slotId = this.threadToSlot.get(threadId);
    return slotId ? this.sessions.get(slotId) : undefined;
  }

  private async requireWorkingDirectory(session: AgentSession): Promise<string> {
    const workingDirectory = clean(session.workingDirectory);
    if (!workingDirectory) {
      throw new Error("Add a working folder in the action settings.");
    }
    await requireDirectory(workingDirectory);
    return workingDirectory;
  }

  private requireIdle(session: AgentSession): void {
    if (isActiveState(session.state)) {
      throw new Error(`${session.label} is already running.`);
    }
  }

  private requireSession(slotId: string): AgentSession {
    const session = this.sessions.get(slotId);
    if (!session) {
      throw new Error("This Codex key is not ready yet.");
    }
    return session;
  }

  private async resumeSession(session: AgentSession): Promise<void> {
    if (!session.threadId || isActiveState(session.state)) {
      return;
    }
    const workingDirectory = clean(session.workingDirectory);
    if (!workingDirectory) {
      return;
    }
    try {
      await appServerClient.ensureConnected(session.codexPath);
      const response = await appServerClient.request<ThreadStartResponse>("thread/resume", {
        threadId: session.threadId,
        cwd: workingDirectory,
        runtimeWorkspaceRoots: [workingDirectory],
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandbox: session.sandbox,
        excludeTurns: true,
        persistExtendedHistory: false,
      });
      session.threadId = response.thread.id;
      session.loaded = true;
      this.threadToSlot.set(response.thread.id, session.slotId);
      await this.configureThreadEffort(session, response.model, response.reasoningEffort);
      session.state = "idle";
      session.error = undefined;
      this.touch(session);
    } catch (error) {
      const detail = readableError(error);
      if (/not found|no rollout|unknown thread/i.test(detail)) {
        await this.clearSession(session);
        return;
      }
      session.error = detail;
      session.state = "error";
      this.touch(session);
    }
  }

  private scheduleIdle(session: AgentSession): void {
    if (session.settleTimer) {
      clearTimeout(session.settleTimer);
    }
    session.settleTimer = setTimeout(() => {
      if (["done", "error", "interrupted"].includes(session.state)) {
        session.state = "idle";
        session.error = undefined;
        this.touch(session);
      }
    }, RESULT_DISPLAY_MS);
  }

  private async setEffort(session: AgentSession, effort: ReasoningEffort): Promise<ReasoningEffort> {
    const supportedEffort = nearestEffort(effort, session.supportedEfforts);
    session.effort = supportedEffort;
    await session.persistEffort?.(supportedEffort);
    if (session.threadId) {
      await appServerClient.ensureConnected(session.codexPath);
      await appServerClient.request("thread/settings/update", {
        threadId: session.threadId,
        reasoningEffort: supportedEffort,
      });
    }
    this.touch(session);
    return supportedEffort;
  }

  private async configureThreadEffort(
    session: AgentSession,
    modelId: string,
    activeEffort?: ReasoningEffort | null,
  ): Promise<void> {
    try {
      const response = await appServerClient.request<ModelListResponse>("model/list", {
        includeHidden: true,
        limit: 100,
      });
      const model =
        response.data.find((candidate) => candidate.id === modelId || candidate.model === modelId) ??
        response.data.find((candidate) => candidate.isDefault);
      const supported = model?.supportedReasoningEfforts.map((option) => option.reasoningEffort) ?? [];
      if (supported.length) {
        session.supportedEfforts = supported.sort(
          (left, right) => EFFORTS.indexOf(left) - EFFORTS.indexOf(right),
        );
      }
    } catch {
      session.supportedEfforts = [...SAFE_EFFORTS];
    }

    const desired = nearestEffort(session.effort, session.supportedEfforts);
    session.effort = desired;
    if (activeEffort !== desired) {
      await appServerClient.request("thread/settings/update", {
        threadId: session.threadId,
        reasoningEffort: desired,
      });
    }
    await session.persistEffort?.(desired);
  }

  private settingsFor(session: AgentSession): AgentSlotSettings {
    return {
      codexPath: session.codexPath,
      continueThread: true,
      name: session.label,
      reasoningEffort: session.effort,
      sandbox: session.sandbox,
      threadId: session.threadId,
      workingDirectory: session.workingDirectory,
    };
  }

  private touch(session: AgentSession): void {
    session.updatedAt = Date.now();
    this.emitChange();
  }

  private waitForTurn(session: AgentSession, turnId: string): Promise<TurnResult> {
    const completed = session.completedTurns.get(turnId);
    if (completed) {
      session.completedTurns.delete(turnId);
      return Promise.resolve(completed);
    }
    return new Promise<TurnResult>((resolve, reject) => {
      session.waiters.set(turnId, { resolve, reject });
    });
  }

  private emitChange(): void {
    this.emit("change");
  }
}

export const codexControl = new CodexControlManager();
