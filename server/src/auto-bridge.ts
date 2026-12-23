import { FigmaBridge } from "./bridge.js";
import { BridgeClient } from "./bridge-client.js";

/**
 * Owns the bridge port when it is free, otherwise joins the current owner as a peer.
 *
 * When the owner goes away (its AI session closed or the process was killed), a peer
 * takes the port over, so the Figma plugin always has a server to reconnect to as long
 * as at least one MCP server is still running. Without this, the remaining peers kept
 * retrying the dead owner and the plugin stayed disconnected until every AI tool restarted.
 */
export class AutoBridge {
  private current!: FigmaBridge | BridgeClient;
  private closed = false;

  private constructor(
    private readonly port: number,
    private readonly host: string
  ) {}

  static async create(port: number, host = "127.0.0.1"): Promise<AutoBridge> {
    const auto = new AutoBridge(port, host);
    auto.current = await auto.ownOrJoin();
    return auto;
  }

  get mode(): "owner" | "peer" {
    return this.current instanceof FigmaBridge ? "owner" : "peer";
  }

  /** Resolves once status() is reliable. */
  async ready() {
    if (this.current instanceof BridgeClient) await this.current.ready();
  }

  status() {
    return this.current.status();
  }

  request(command: string, params: Record<string, unknown> = {}, timeoutMs = 30000) {
    return this.current.request(command, params, timeoutMs);
  }

  close() {
    this.closed = true;
    this.current.close();
  }

  private async ownOrJoin(): Promise<FigmaBridge | BridgeClient> {
    try {
      return await FigmaBridge.create(this.port, this.host);
    } catch (error) {
      if ((error as { code?: string }).code !== "EADDRINUSE") throw error;
      console.error(`[open-figma-mcp] port ${this.port} in use; joining existing bridge as peer`);
      return new BridgeClient(this.port, this.host, () => this.takeOver());
    }
  }

  /** Called by the peer when it loses the owner. Resolves true if this process is now the owner. */
  private async takeOver(): Promise<boolean> {
    if (this.closed) return false;
    let owner: FigmaBridge;
    try {
      owner = await FigmaBridge.create(this.port, this.host);
    } catch (error) {
      // Another peer was faster; keep retrying as a peer and join the new owner.
      if ((error as { code?: string }).code === "EADDRINUSE") return false;
      console.error("[open-figma-mcp] bridge takeover failed:", error);
      return false;
    }
    if (this.closed) {
      owner.close();
      return false;
    }
    const previous = this.current;
    this.current = owner;
    previous.close();
    console.error("[open-figma-mcp] bridge owner went away; this server took over the bridge");
    return true;
  }
}
