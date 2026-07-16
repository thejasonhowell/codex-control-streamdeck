import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { createInterface, type Interface as ReadLineInterface } from "node:readline";

type JsonObject = Record<string, unknown>;
type RequestId = number | string;

type PendingRequest = {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
  timeout: NodeJS.Timeout;
};

type AppServerMessage = {
  id?: RequestId;
  method?: string;
  params?: JsonObject;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
};

export type AppServerConnectionState = "connected" | "connecting" | "disconnected";

const DEFAULT_CODEX_PATHS = [
  "/Applications/ChatGPT.app/Contents/Resources/codex",
  "/Applications/ChatGPT Classic.app/Contents/Resources/codex",
  "/opt/homebrew/bin/codex",
  "/usr/local/bin/codex",
];
const REQUEST_TIMEOUT_MS = 30_000;

function clean(value: string | undefined): string {
  return value?.trim() ?? "";
}

function detectedCodexPath(): string {
  return DEFAULT_CODEX_PATHS.find((path) => existsSync(path)) ?? "codex";
}

function protocolError(error: AppServerMessage["error"]): Error {
  const message = error?.message?.trim() || "Codex App Server request failed.";
  return new Error(error?.code === undefined ? message : `${message} (${error.code})`);
}

export class AppServerClient extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | undefined;
  private connectionPromise: Promise<void> | undefined;
  private nextRequestId = 1;
  private pending = new Map<RequestId, PendingRequest>();
  private reader: ReadLineInterface | undefined;
  private state: AppServerConnectionState = "disconnected";

  get connectionState(): AppServerConnectionState {
    return this.state;
  }

  async ensureConnected(codexPath?: string): Promise<void> {
    if (this.state === "connected") {
      return;
    }
    if (this.connectionPromise) {
      return this.connectionPromise;
    }

    this.connectionPromise = this.connect(clean(codexPath) || detectedCodexPath());
    try {
      await this.connectionPromise;
    } finally {
      this.connectionPromise = undefined;
    }
  }

  async request<T>(method: string, params?: JsonObject): Promise<T> {
    if (!this.child?.stdin.writable) {
      throw new Error("Codex App Server is not connected.");
    }

    const id = this.nextRequestId++;
    const request = new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex App Server timed out while handling ${method}.`));
      }, REQUEST_TIMEOUT_MS);

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timeout,
      });
    });

    this.write({ id, method, params: params ?? {} });
    return request;
  }

  notify(method: string, params?: JsonObject): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  respond(id: RequestId, result: unknown): void {
    this.write({ id, result });
  }

  respondError(id: RequestId, code: number, message: string): void {
    this.write({ id, error: { code, message } });
  }

  disconnect(): void {
    this.reader?.close();
    this.reader = undefined;
    this.child?.kill();
    this.child = undefined;
    this.rejectPending(new Error("Codex App Server disconnected."));
    this.setState("disconnected");
  }

  private async connect(executable: string): Promise<void> {
    this.setState("connecting");

    const child = spawn(executable, ["app-server", "--listen", "stdio://"], {
      env: {
        ...process.env,
        PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
      },
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      const detail = chunk.trim();
      if (detail) {
        console.error(`[Codex App Server] ${detail}`);
      }
    });

    child.on("error", (error) => {
      this.handleDisconnect(error);
    });
    child.on("exit", (code, signal) => {
      const detail = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
      this.handleDisconnect(new Error(`Codex App Server exited with ${detail}.`));
    });

    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });

    this.reader = createInterface({ input: child.stdout });
    this.reader.on("line", (line) => this.handleLine(line));

    try {
      await this.request("initialize", {
        clientInfo: {
          name: "stream_deck_codex_control",
          title: "Codex Control for Stream Deck",
          version: "0.2.1",
        },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
        },
      });
      this.notify("initialized");
      this.setState("connected");
    } catch (error) {
      child.kill();
      throw error;
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }

    let message: AppServerMessage;
    try {
      message = JSON.parse(trimmed) as AppServerMessage;
    } catch {
      console.error(`[Codex App Server] Ignored non-JSON output: ${trimmed.slice(0, 200)}`);
      return;
    }

    if (message.id !== undefined && message.method) {
      this.emit("serverRequest", message);
      return;
    }

    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      clearTimeout(pending.timeout);
      if (message.error) {
        pending.reject(protocolError(message.error));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method) {
      this.emit("notification", message);
    }
  }

  private handleDisconnect(error: Error): void {
    if (this.state === "disconnected" && !this.child) {
      return;
    }
    this.reader?.close();
    this.reader = undefined;
    this.child = undefined;
    this.rejectPending(error);
    this.setState("disconnected");
    this.emit("disconnect", error);
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private setState(state: AppServerConnectionState): void {
    if (this.state === state) {
      return;
    }
    this.state = state;
    this.emit("connectionState", state);
  }

  private write(message: JsonObject): void {
    if (!this.child?.stdin.writable) {
      throw new Error("Codex App Server is not connected.");
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
}

export const appServerClient = new AppServerClient();
