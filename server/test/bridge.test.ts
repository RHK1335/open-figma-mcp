// Tests for server/src/bridge.ts: who may connect, and one plugin window replacing another.

import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, describe, it } from "node:test";
import { WebSocket } from "ws";
import { FigmaBridge, isAllowedOrigin, PLUGIN_REPLACED } from "../src/bridge";
import { BridgeClient } from "../src/bridge-client";
import { normalizeScreenKey } from "../src/registry";

const open: Array<{ close(): void }> = [];
after(() => open.forEach((item) => item.close()));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function start() {
  const port = await freePort();
  const bridge = await FigmaBridge.create(port);
  open.push(bridge);
  return { port, bridge };
}

/** Connects and resolves once open (true) or refused/closed (false). */
async function connect(port: number, origin?: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, (origin === undefined ? {} : { origin }) as any);
  open.push({ close: () => socket.close() });
  const closed = new Promise<number>((resolve) => socket.on("close", (code) => resolve(code as number)));
  const opened = await new Promise<boolean>((resolve) => {
    socket.on("open", () => resolve(true));
    socket.on("error", () => resolve(false));
  });
  return { socket, opened, closed };
}

async function plugin(port: number, name: string, received: string[] = []) {
  const { socket, closed } = await connect(port, "null");
  socket.on("message", (raw: { toString(): string }) => {
    const request = JSON.parse(raw.toString());
    received.push(request.command);
    if (request.command !== "hang") socket.send(JSON.stringify({ id: request.id, ok: true, result: name }));
  });
  socket.send(JSON.stringify({ type: "register", role: "plugin" }));
  socket.send(JSON.stringify({ type: "plugin_status", payload: { fileName: name } }));
  return { socket, closed };
}

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const fileOf = (bridge: FigmaBridge) => (bridge.status().lastPluginStatus as { fileName?: string } | null)?.fileName;

describe("who may connect", () => {
  it("knows allowed origins", () => {
    for (const origin of [undefined, "null", "https://www.figma.com"]) assert.equal(isAllowedOrigin(origin), true);
    for (const origin of ["https://example.com", "http://localhost:3000", "https://www.figma.com.evil.com", "file://", ""]) assert.equal(isAllowedOrigin(origin), false, origin);
  });

  it("refuses web pages, and commands from any browser connection", async () => {
    const { port, bridge } = await start();
    const received: string[] = [];
    await plugin(port, "A", received);
    await waitFor(() => fileOf(bridge) === "A");
    assert.equal((await connect(port, "https://example.com")).opened, false);
    // A sandboxed iframe also has the origin "null", like the plugin: it must not get to send commands.
    for (const first of [{ id: "x", command: "delete_nodes", params: {} }, { type: "register", role: "mcp_peer" }]) {
      const page = await connect(port, "null");
      page.socket.send(JSON.stringify(first));
      page.socket.send(JSON.stringify({ id: "y", command: "delete_nodes", params: {} }));
      assert.equal(await page.closed, 1008);
    }
    assert.deepEqual(received, []);
    assert.equal(await bridge.request("get_metadata"), "A");
  });

  it("still lets another MCP server join and send commands", async () => {
    const { port, bridge } = await start();
    await plugin(port, "A");
    await waitFor(() => fileOf(bridge) === "A");
    const client = new BridgeClient(port);
    open.push(client);
    assert.equal(await client.request("get_metadata"), "A");
  });
});

describe("plugin opened in a second file", () => {
  it("newest window wins, the old one is told not to reconnect, running requests fail at once", async () => {
    const { port, bridge } = await start();
    const first = await plugin(port, "A");
    await waitFor(() => fileOf(bridge) === "A");
    const startedAt = Date.now();
    const pending = assert.rejects(bridge.request("hang", {}, 5000), /took over the bridge/);
    await plugin(port, "B");
    await pending;
    assert.ok(Date.now() - startedAt < 1000);
    assert.equal(await first.closed, PLUGIN_REPLACED);
    await waitFor(() => fileOf(bridge) === "B");
    assert.equal(await bridge.request("get_metadata"), "B");
  });

  it("forgets the file when the plugin goes away", async () => {
    const { port, bridge } = await start();
    const { socket } = await plugin(port, "A");
    await waitFor(() => fileOf(bridge) === "A");
    socket.close();
    await waitFor(() => !bridge.status().pluginConnected);
    assert.equal(bridge.status().lastPluginStatus, null);
  });
});

describe("other", () => {
  it("a client gives up when something else holds the port", async () => {
    const port = await freePort();
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(port, "127.0.0.1", resolve));
    const client = new BridgeClient(port);
    open.push(client, { close: () => other.close() });
    await assert.rejects(client.request("get_metadata", {}, 200), /No open-figma-mcp bridge answered/);
  });

  it("screen keys keep non-English letters apart", () => {
    assert.notEqual(normalizeScreenKey("ürün"), normalizeScreenKey("örün"));
    assert.equal(normalizeScreenKey("GİRİŞ Ekranı"), normalizeScreenKey("giriş ekranı"));
    assert.equal(normalizeScreenKey(" Order / Details "), "order-details");
  });
});
