import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocket, WebSocketServer, type WebSocketConnection } from "ws";
import { Deadline, maxWaitMs, type LastError, type ProgressMessage } from "./waiting.js";

type BridgeStatus = {
  connected: boolean;
  mode: "owner";
  host: string;
  port: number;
  ownerConnected: boolean;
  pluginConnected: boolean;
  peers: number;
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

type RoutedRequest = {
  peerId: string;
  originalId: string;
  command: string;
  deadline: Deadline;
};

type PeerEntry = {
  id: string;
  socket: WebSocketConnection;
  routedIds: Set<string>;
};

type PluginMessage = {
  id?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
  type?: string;
  payload?: unknown;
  command?: string;
  params?: Record<string, unknown>;
  role?: string;
  requestId?: string;
  timeoutMs?: number;
};

/** Close code for a plugin window that lost the bridge to a newer one; ui.html does not reconnect on it. */
export const PLUGIN_REPLACED = 4001;

const REPLACED_MESSAGE = "The Figma plugin was opened in another file (or reopened) and that window took over the bridge. Check figma_status for the connected file, then retry.";

/**
 * Who may connect. Browsers always send an Origin header and page scripts cannot change it:
 * - no Origin: a local program (another MCP server joining as a peer).
 * - "null" (Figma plugin windows) or figma.com: the plugin.
 * - anything else: a web page the user happens to have open.
 */
export function isAllowedOrigin(origin: string | undefined) {
  return origin === undefined || origin === "null" || origin === "https://www.figma.com";
}

export class FigmaBridge {
  private readonly httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "null",
        "access-control-allow-methods": "GET, OPTIONS",
        "access-control-allow-headers": "*"
      });
      res.end();
      return;
    }

    if (req.url === "/health") {
      res.writeHead(200, {
        "access-control-allow-origin": "null",
        "content-type": "application/json"
      });
      res.end(JSON.stringify({ ok: true, service: "open-figma-mcp", mode: "owner", peers: this.peers.size, plugin: this.plugin?.readyState === WebSocket.OPEN }));
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "not found" }));
  });
  private readonly wss: WebSocketServer;
  private readonly ownPending = new Map<string, PendingRequest>();
  private readonly routedPending = new Map<string, RoutedRequest>();
  private readonly peers = new Map<string, PeerEntry>();
  private plugin: WebSocketConnection | null = null;
  private counter = 0;
  private peerCounter = 0;
  private lastPluginStatus: unknown = null;
  private lastError: LastError | null = null;

  private constructor(
    private readonly port: number,
    private readonly host: string
  ) {
    this.wss = new WebSocketServer({
      server: this.httpServer,
      maxPayload: 100 * 1024 * 1024,
      verifyClient: ({ origin, req }) => {
        const allowed = isAllowedOrigin(req.headers.origin ?? origin);
        if (!allowed) console.error(`[open-figma-mcp] refused a connection from ${req.headers.origin ?? origin}`);
        return allowed;
      }
    });

    this.wss.on("connection", (socket, req) => this.handleConnection(socket, req.headers.origin !== undefined));
    this.wss.on("error", (err) => {
      const code = (err as Error & { code?: string }).code;
      if (code === "EADDRINUSE") return;
      console.error("[open-figma-mcp] WebSocket server error:", err);
    });
  }

  static create(port: number, host = "127.0.0.1"): Promise<FigmaBridge> {
    return new Promise((resolve, reject) => {
      const bridge = new FigmaBridge(port, host);
      const onError = (err: Error) => {
        bridge.httpServer.removeListener("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        bridge.httpServer.removeListener("error", onError);
        console.error(`[open-figma-mcp] bridge owner listening on http://${host}:${port}`);
        resolve(bridge);
      };
      bridge.httpServer.once("error", onError);
      bridge.httpServer.once("listening", onListening);
      bridge.httpServer.listen(port, host);
    });
  }

  status(): BridgeStatus {
    const pluginConnected = this.plugin?.readyState === WebSocket.OPEN;
    return {
      connected: pluginConnected,
      mode: "owner",
      host: this.host,
      port: this.port,
      ownerConnected: true,
      pluginConnected,
      peers: this.peers.size,
      pendingRequests: this.ownPending.size + this.routedPending.size,
      lastPluginStatus: this.lastPluginStatus,
      lastError: this.lastError
    };
  }

  request(command: string, params: Record<string, unknown> = {}, timeoutMs = 30000) {
    if (!this.plugin || this.plugin.readyState !== WebSocket.OPEN) {
      throw new Error("Figma plugin is not connected. Start this MCP server, then run the plugin in Figma Desktop.");
    }

    const id = this.nextId();
    const payload = { id, command, params };

    return new Promise<unknown>((resolve, reject) => {
      const deadline = new Deadline(timeoutMs, (message) => {
        this.ownPending.delete(id);
        this.noteError(command, "timeout", message);
        reject(new Error(message));
      }, command);

      this.ownPending.set(id, { command, resolve, reject, deadline });

      try {
        this.plugin?.send(JSON.stringify(payload));
      } catch (error) {
        deadline.clear();
        this.ownPending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  close() {
    this.rejectAllOwnPending("Figma bridge closed.");
    this.rejectAllRoutedPending("Figma bridge closed.");
    this.plugin?.close(1000, "bridge closed");
    for (const peer of this.peers.values()) {
      peer.socket.close(1000, "bridge closed");
    }
    this.peers.clear();
    this.wss.close();
    this.httpServer.close();
  }

  /** @param fromBrowser The connection has an Origin header: it can be the plugin, never a peer that sends commands. */
  private handleConnection(socket: WebSocketConnection, fromBrowser: boolean) {
    let role: "plugin" | "mcp_peer" | "unknown" = "unknown";
    let peerId: string | null = null;

    // Without a listener, a broken frame or an oversized message would be an uncaught exception.
    socket.on("error", (err) => console.error("[open-figma-mcp] socket error:", err.message));

    socket.on("message", (raw) => {
      const text = raw.toString();
      let message: PluginMessage;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }

      if (role === "unknown") {
        if (fromBrowser && (message.role === "mcp_peer" || message.command)) {
          console.error("[open-figma-mcp] refused commands from a browser connection");
          socket.close(1008, "only the Figma plugin may connect from a browser");
          return;
        }
        if (message.type === "register" && (message.role === "plugin" || message.role === "mcp_peer")) {
          role = message.role;
          if (role === "plugin") this.attachPlugin(socket);
          else {
            peerId = this.attachPeer(socket);
          }
          return;
        }
        if (message.command && message.id) {
          role = "mcp_peer";
          peerId = this.attachPeer(socket);
        } else {
          role = "plugin";
          this.attachPlugin(socket);
        }
      }

      if (role === "plugin") {
        if (this.plugin === socket) this.handlePluginMessage(message);
      } else if (role === "mcp_peer" && peerId) {
        this.handlePeerMessage(peerId, message);
      }
    });

    socket.on("close", () => {
      if (role === "plugin" && this.plugin === socket) {
        this.plugin = null;
        this.lastPluginStatus = null;
        console.error("[open-figma-mcp] Figma plugin disconnected");
        this.rejectAllOwnPending("Figma plugin disconnected.");
        this.rejectAllRoutedPending("Figma plugin disconnected.");
        this.broadcastToPeers({ type: "plugin_disconnected" });
      } else if (role === "mcp_peer" && peerId) {
        this.detachPeer(peerId);
      }
    });
  }

  private attachPlugin(socket: WebSocketConnection) {
    if (this.plugin && this.plugin !== socket && this.plugin.readyState === WebSocket.OPEN) {
      console.error("[open-figma-mcp] replacing existing Figma plugin connection");
      const replaced = this.plugin;
      this.plugin = null;
      this.lastPluginStatus = null;
      // The answers can no longer arrive: say so now instead of letting the requests time out.
      this.rejectAllOwnPending(REPLACED_MESSAGE);
      this.rejectAllRoutedPending(REPLACED_MESSAGE);
      replaced.close(PLUGIN_REPLACED, "replaced by newer Figma plugin connection");
    }
    this.plugin = socket;
    console.error(`[open-figma-mcp] Figma plugin connected on ws://${this.host}:${this.port}/ws`);
    this.broadcastToPeers({ type: "plugin_connected" });
  }

  private attachPeer(socket: WebSocketConnection): string {
    this.peerCounter += 1;
    const id = `peer-${Date.now()}-${this.peerCounter}`;
    this.peers.set(id, { id, socket, routedIds: new Set() });
    console.error(`[open-figma-mcp] MCP peer connected (${id}); peers=${this.peers.size}`);
    if (this.plugin?.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ type: "plugin_connected" }));
        if (this.lastPluginStatus) {
          socket.send(JSON.stringify({ type: "plugin_status", payload: this.lastPluginStatus }));
        }
      } catch {
      }
    } else {
      try { socket.send(JSON.stringify({ type: "plugin_disconnected" })); } catch {}
    }
    return id;
  }

  private detachPeer(peerId: string) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    for (const internalId of peer.routedIds) {
      const routed = this.routedPending.get(internalId);
      if (routed) {
        routed.deadline.clear();
        this.routedPending.delete(internalId);
      }
    }
    this.peers.delete(peerId);
    console.error(`[open-figma-mcp] MCP peer disconnected (${peerId}); peers=${this.peers.size}`);
  }

  private nextId() {
    this.counter += 1;
    return `req-${Date.now()}-${this.counter}`;
  }

  private handlePluginMessage(message: PluginMessage) {
    if (message.type === "plugin_status") {
      this.lastPluginStatus = message.payload ?? message;
      if (typeof message.payload === "object" && message.payload) {
        const status = message.payload as { fileName?: string; pageName?: string; selectionCount?: number };
        console.error(
          `[open-figma-mcp] status file="${status.fileName || "unknown"}" page="${status.pageName || "unknown"}" selection=${status.selectionCount ?? 0}`
        );
      }
      this.broadcastToPeers({ type: "plugin_status", payload: this.lastPluginStatus });
      return;
    }

    if (message.type === "progress") {
      this.handleProgress(message as ProgressMessage);
      return;
    }

    if (!message.id) return;

    const ownPending = this.ownPending.get(message.id);
    if (ownPending) {
      ownPending.deadline.clear();
      this.ownPending.delete(message.id);
      if (message.ok) ownPending.resolve(message.result);
      else {
        const error = message.error || `${ownPending.command} failed in Figma plugin.`;
        this.noteError(ownPending.command, "plugin_error", error);
        ownPending.reject(new Error(error));
      }
      return;
    }

    const routed = this.routedPending.get(message.id);
    if (routed) {
      routed.deadline.clear();
      if (!message.ok) this.noteError(routed.command, "plugin_error", message.error || `${routed.command} failed in Figma plugin.`);
      this.routedPending.delete(message.id);
      const peer = this.peers.get(routed.peerId);
      if (peer) {
        peer.routedIds.delete(message.id);
        try {
          peer.socket.send(
            JSON.stringify({
              id: routed.originalId,
              ok: message.ok,
              result: message.result,
              error: message.error
            })
          );
        } catch (err) {
          console.error("[open-figma-mcp] failed to route plugin response to peer:", err);
        }
      }
    }
  }

  /** Plugin heartbeat for a running request: restart its timer and pass it on to the peer that asked. */
  private handleProgress(progress: ProgressMessage) {
    if (!progress.requestId) return;
    const own = this.ownPending.get(progress.requestId);
    if (own) {
      own.deadline.touch(progress);
      return;
    }
    const routed = this.routedPending.get(progress.requestId);
    if (!routed) return;
    routed.deadline.touch(progress);
    const peer = this.peers.get(routed.peerId);
    try {
      peer?.socket.send(JSON.stringify({ ...progress, requestId: routed.originalId }));
    } catch {
    }
  }

  private noteError(command: string, kind: LastError["kind"], message: string) {
    this.lastError = { at: new Date().toISOString(), command, kind, message };
  }

  private handlePeerMessage(peerId: string, message: PluginMessage) {
    if (message.type === "register") return;
    if (!message.command || !message.id) return;

    if (!this.plugin || this.plugin.readyState !== WebSocket.OPEN) {
      const peer = this.peers.get(peerId);
      peer?.socket.send(
        JSON.stringify({
          id: message.id,
          ok: false,
          error: "Figma plugin is not connected to the bridge owner."
        })
      );
      return;
    }

    const internalId = this.nextId();
    // The peer keeps its own (usually shorter) timer; this one only frees the entry if the
    // peer never hears back. Peers that send timeoutMs get a little more than they asked for.
    const peerTimeout = Number(message.timeoutMs);
    const timeoutMs = Math.max(120000, Number.isFinite(peerTimeout) ? peerTimeout + 5000 : 0);
    const command = message.command;
    const deadline = new Deadline(timeoutMs, (error) => {
      const routed = this.routedPending.get(internalId);
      if (!routed) return;
      this.routedPending.delete(internalId);
      this.noteError(command, "timeout", error);
      const peer = this.peers.get(routed.peerId);
      peer?.routedIds.delete(internalId);
      peer?.socket.send(JSON.stringify({ id: routed.originalId, ok: false, error }));
    }, command, maxWaitMs(timeoutMs) + 5000);

    this.routedPending.set(internalId, { peerId, originalId: message.id, command, deadline });
    const peer = this.peers.get(peerId);
    peer?.routedIds.add(internalId);

    try {
      this.plugin.send(JSON.stringify({ id: internalId, command: message.command, params: message.params || {} }));
    } catch (err) {
      deadline.clear();
      this.routedPending.delete(internalId);
      peer?.routedIds.delete(internalId);
      peer?.socket.send(
        JSON.stringify({ id: message.id, ok: false, error: err instanceof Error ? err.message : String(err) })
      );
    }
  }

  private broadcastToPeers(payload: unknown) {
    const data = JSON.stringify(payload);
    for (const peer of this.peers.values()) {
      if (peer.socket.readyState === WebSocket.OPEN) {
        try {
          peer.socket.send(data);
        } catch {
        }
      }
    }
  }

  private rejectAllOwnPending(reason: string) {
    for (const [, pending] of this.ownPending) {
      pending.deadline.clear();
      this.noteError(pending.command, "disconnected", reason);
      pending.reject(new Error(reason));
    }
    this.ownPending.clear();
  }

  private rejectAllRoutedPending(reason: string) {
    for (const [internalId, routed] of this.routedPending) {
      routed.deadline.clear();
      const peer = this.peers.get(routed.peerId);
      peer?.routedIds.delete(internalId);
      peer?.socket.send(
        JSON.stringify({ id: routed.originalId, ok: false, error: reason })
      );
    }
    this.routedPending.clear();
  }
}
