import { WebSocket } from "ws";
import { Deadline, type LastError, type ProgressMessage } from "./waiting.js";

type ClientStatus = {
  connected: boolean;
  mode: "peer";
  host: string;
  port: number;
  ownerConnected: boolean;
  pluginConnected: boolean;
  pendingRequests: number;
  lastPluginStatus: unknown;
  lastError: LastError | null;
};

type PendingRequest = {
  command: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  deadline: Deadline;
};

type Message = {
  id?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
  type?: string;
  payload?: unknown;
  requestId?: string;
};

export class BridgeClient {
  private socket: WebSocket | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private counter = 0;
  private connectedOnce = false;
  private pluginAlive = false;
  private lastPluginStatus: unknown = null;
  private lastError: LastError | null = null;
  private connectionPromise: Promise<void>;
  private connectResolve!: () => void;
  private connectReject!: (err: Error) => void;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private connectedAt = 0;

  /**
   * @param onOwnerLost Called when the connection to the owner closes. If it resolves
   * true, this process became the owner and the client stops retrying.
   */
  constructor(
    private readonly port: number,
    private readonly host = "127.0.0.1",
    private readonly onOwnerLost?: () => Promise<boolean>
  ) {
    this.connectionPromise = new Promise((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
    });
    this.connectionPromise.catch(() => {});
    this.connect();
  }

  status(): ClientStatus {
    const ownerConnected = this.socket?.readyState === WebSocket.OPEN;
    return {
      connected: ownerConnected && this.pluginAlive,
      mode: "peer",
      host: this.host,
      port: this.port,
      ownerConnected,
      pluginConnected: this.pluginAlive,
      pendingRequests: this.pending.size,
      lastPluginStatus: this.lastPluginStatus,
      lastError: this.lastError
    };
  }

  /** Wait until the owner had time to say whether the plugin is connected; right after joining, status() cannot know. */
  async ready() {
    await this.waitForConnection(2000).catch(() => {});
    const end = this.connectedAt + 300;
    while (!this.lastPluginStatus && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
  }

  async request(command: string, params: Record<string, unknown> = {}, timeoutMs = 30000) {
    await this.waitForConnection(timeoutMs);
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error("Open Figma MCP bridge owner is not reachable.");
    }

    const id = this.nextId();
    const payload = { id, command, params, timeoutMs };

    return new Promise<unknown>((resolve, reject) => {
      const deadline = new Deadline(timeoutMs, (message) => {
        this.pending.delete(id);
        this.noteError(command, "timeout", message);
        reject(new Error(message));
      }, command);

      this.pending.set(id, { command, resolve, reject, deadline });

      try {
        this.socket?.send(JSON.stringify(payload));
      } catch (error) {
        deadline.clear();
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** The first connection can hang when something other than this server holds the port. */
  private async waitForConnection(timeoutMs: number) {
    if (this.connectedOnce) return;
    const waitMs = Math.min(timeoutMs, 10000);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(
        `No open-figma-mcp bridge answered on ${this.host}:${this.port} within ${Math.round(waitMs / 1000)} s. Another program may be using the port; set FIGMA_MCP_PORT.`
      )), waitMs);
    });
    try {
      await Promise.race([this.connectionPromise, expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  close() {
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectAllPending("Bridge client closed.");
    this.connectReject(new Error("Bridge client closed."));
    try {
      this.socket?.close(1000, "client closed");
    } catch {
    }
    this.socket = null;
  }

  private connect() {
    if (this.disposed) return;
    const ws = new WebSocket(`ws://${this.host}:${this.port}/ws`);
    this.socket = ws;

    ws.on("open", () => {
      try {
        ws.send(JSON.stringify({ type: "register", role: "mcp_peer" }));
      } catch (err) {
        console.error("[open-figma-mcp] peer register send failed:", err);
      }
      if (!this.connectedOnce) {
        this.connectedOnce = true;
        this.connectedAt = Date.now();
        this.connectResolve();
        console.error(`[open-figma-mcp] peer connected to bridge owner ws://${this.host}:${this.port}/ws`);
      } else {
        console.error("[open-figma-mcp] peer reconnected to bridge owner");
      }
    });

    ws.on("message", (raw) => this.handleMessage(raw.toString()));

    ws.on("error", (err) => {
      console.error("[open-figma-mcp] peer socket error:", err.message);
    });

    ws.on("close", () => {
      this.socket = null;
      this.pluginAlive = false;
      this.lastPluginStatus = null;
      this.rejectAllPending("Bridge owner connection closed.");
      if (this.disposed) return;
      const retry = () => {
        if (this.disposed) return;
        console.error("[open-figma-mcp] peer disconnected from bridge owner; retrying in 1500ms");
        this.reconnectTimer = setTimeout(() => this.connect(), 1500);
      };
      if (!this.onOwnerLost) {
        retry();
        return;
      }
      this.onOwnerLost().then((tookOver) => {
        if (!tookOver) retry();
      }, retry);
    });
  }

  private nextId() {
    this.counter += 1;
    return `peer-${process.pid}-${this.counter}`;
  }

  private handleMessage(raw: string) {
    let message: Message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }

    if (message.type === "plugin_status") {
      this.lastPluginStatus = message.payload ?? message;
      this.pluginAlive = true;
      return;
    }

    if (message.type === "plugin_connected") {
      this.pluginAlive = true;
      return;
    }

    if (message.type === "plugin_disconnected") {
      this.pluginAlive = false;
      this.lastPluginStatus = null;
      return;
    }

    if (message.type === "progress") {
      if (message.requestId) this.pending.get(message.requestId)?.deadline.touch(message as ProgressMessage);
      return;
    }

    if (!message.id) return;

    const pending = this.pending.get(message.id);
    if (!pending) return;

    pending.deadline.clear();
    this.pending.delete(message.id);

    if (message.ok) pending.resolve(message.result);
    else {
      const error = message.error || `${pending.command} failed in Figma plugin.`;
      this.noteError(pending.command, "plugin_error", error);
      pending.reject(new Error(error));
    }
  }

  private noteError(command: string, kind: LastError["kind"], message: string) {
    this.lastError = { at: new Date().toISOString(), command, kind, message };
  }

  private rejectAllPending(reason: string) {
    for (const [, pending] of this.pending) {
      pending.deadline.clear();
      this.noteError(pending.command, "disconnected", reason);
      pending.reject(new Error(reason));
    }
    this.pending.clear();
  }
}
