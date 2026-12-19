// Tests for plugin progress messages: a slow request stays alive while the plugin reports
// progress (owner and peer), and a timeout says what the plugin was doing.

import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, describe, it } from "node:test";
import { WebSocket } from "ws";
import { AutoBridge } from "../src/auto-bridge";
import { Deadline, effectiveTimeoutMs, timeoutMessage } from "../src/waiting";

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(20);
  }
}

/**
 * A fake plugin: answers each request after answerAfterMs, sending progress every
 * progressEveryMs meanwhile (0 = never).
 */
async function fakePlugin(port: number, answerAfterMs: number, progressEveryMs: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  open.push({ close: () => ws.close() });
  await new Promise((resolve) => ws.on("open", resolve));
  ws.send(JSON.stringify({ type: "register", role: "plugin" }));
  ws.on("message", (raw) => {
    const request = JSON.parse(raw.toString());
    if (!request.id) return;
    const timer = progressEveryMs > 0
      ? setInterval(() => ws.send(JSON.stringify({ type: "progress", requestId: request.id, activity: { stage: "loading page", pageId: "2:4", pageName: "Products" } })), progressEveryMs)
      : null;
    setTimeout(() => {
      if (timer) clearInterval(timer);
      ws.send(JSON.stringify({ id: request.id, ok: true, result: { command: request.command } }));
    }, answerAfterMs);
  });
  return ws;
}

describe("waiting", () => {
  it("OPEN_FIGMA_MCP_TIMEOUT_MS raises, never lowers, a tool's timeout", () => {
    const before = process.env.OPEN_FIGMA_MCP_TIMEOUT_MS;
    try {
      delete process.env.OPEN_FIGMA_MCP_TIMEOUT_MS;
      assert.equal(effectiveTimeoutMs(undefined), 30000);
      assert.equal(effectiveTimeoutMs(60000), 60000);
      process.env.OPEN_FIGMA_MCP_TIMEOUT_MS = "90000";
      assert.equal(effectiveTimeoutMs(60000), 90000);
      assert.equal(effectiveTimeoutMs(120000), 120000);
    } finally {
      if (before === undefined) delete process.env.OPEN_FIGMA_MCP_TIMEOUT_MS;
      else process.env.OPEN_FIGMA_MCP_TIMEOUT_MS = before;
    }
  });

  it("timeout messages say what happened, never blame the internet", () => {
    const silent = timeoutMessage("get_nodes_info", 60000, 60000, null, false);
    const stalled = timeoutMessage("get_nodes_info", 70000, 30000, { type: "progress", activity: { stage: "loading page", pageId: "2:4", pageName: "Products" } }, false);
    assert.match(silent, /connected but sent nothing back/);
    assert.match(stalled, /loading page page "Products" \(2:4\)/);
    for (const text of [silent, stalled]) assert.doesNotMatch(text, /internet/i);
  });

  it("a deadline restarts on progress and still stops at the hard cap", async () => {
    let fired = "";
    const deadline = new Deadline(100, (message) => { fired = message; }, "search_nodes", 400);
    for (let index = 0; index < 3; index += 1) {
      await sleep(60);
      deadline.touch({ type: "progress", activity: { stage: "searching page" } });
    }
    assert.equal(fired, "", "progress kept it alive past its 100 ms timeout");
    // Keep reporting progress: only the 400 ms cap can stop it now.
    const end = Date.now() + 1000;
    while (!fired && Date.now() < end) {
      await sleep(40);
      if (!fired) deadline.touch({ type: "progress", activity: { stage: "searching page" } });
    }
    assert.match(fired, /Gave up on search_nodes/);
    deadline.clear();
  });

  it("a deadline without progress fires after its timeout with the last activity", async () => {
    let fired = "";
    const deadline = new Deadline(80, (message) => { fired = message; }, "get_node", 10000);
    deadline.touch({ type: "progress", activity: { stage: "loading page", pageId: "2:4", pageName: "Products" } });
    await sleep(200);
    assert.match(fired, /stopped reporting progress on get_node.*Products/);
    deadline.clear();
  });
});

describe("progress over the bridge", () => {
  it("keeps an owner request alive while the plugin reports progress", async () => {
    const port = await freePort();
    const owner = await AutoBridge.create(port);
    open.push(owner);
    assert.equal(owner.mode, "owner");
    await fakePlugin(port, 600, 100);
    await waitFor(() => owner.status().pluginConnected);
    assert.deepEqual(await owner.request("get_nodes_info", {}, 250), { command: "get_nodes_info" });
  });

  it("forwards progress to a peer, so its request survives too", async () => {
    const port = await freePort();
    const owner = await AutoBridge.create(port);
    const peer = await AutoBridge.create(port);
    open.push(owner, peer);
    await fakePlugin(port, 600, 100);
    await waitFor(() => owner.status().pluginConnected && peer.status().pluginConnected);
    assert.deepEqual(await peer.request("search_nodes", {}, 250), { command: "search_nodes" });
  });

  it("times out a silent plugin with a clear message and records it in status", async () => {
    const port = await freePort();
    const owner = await AutoBridge.create(port);
    const peer = await AutoBridge.create(port);
    open.push(owner, peer);
    await fakePlugin(port, 2000, 0);
    await waitFor(() => owner.status().pluginConnected && peer.status().pluginConnected);
    await assert.rejects(peer.request("get_nodes_info", {}, 200), /connected but sent nothing back/);
    const status = peer.status() as { lastError: { command: string; kind: string } | null };
    assert.equal(status.lastError?.command, "get_nodes_info");
    assert.equal(status.lastError?.kind, "timeout");
  });
});
