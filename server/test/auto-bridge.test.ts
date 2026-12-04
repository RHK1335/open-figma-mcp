// Tests for server/src/auto-bridge.ts (owner handover between MCP servers).

import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, describe, it } from "node:test";
import { AutoBridge } from "../src/auto-bridge";

const open: AutoBridge[] = [];
after(() => open.forEach((bridge) => bridge.close()));

async function start(port: number) {
  const bridge = await AutoBridge.create(port);
  open.push(bridge);
  return bridge;
}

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

async function waitFor(check: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("bridge handover", () => {
  it("first server owns the port, the next one joins as a peer", async () => {
    const port = await freePort();
    const owner = await start(port);
    const peer = await start(port);
    assert.equal(owner.mode, "owner");
    assert.equal(peer.mode, "peer");
    await waitFor(() => peer.status().ownerConnected);
  });

  it("a peer takes over when the owner goes away", async () => {
    const port = await freePort();
    const owner = await start(port);
    const peer = await start(port);
    await waitFor(() => peer.status().ownerConnected);

    owner.close();

    await waitFor(() => peer.mode === "owner");
    assert.equal(peer.status().mode, "owner");
  });

  it("with several peers, one takes over and the others join it", async () => {
    const port = await freePort();
    const owner = await start(port);
    const peers = [await start(port), await start(port), await start(port)];
    await waitFor(() => peers.every((peer) => peer.status().ownerConnected));

    owner.close();

    await waitFor(() => peers.some((peer) => peer.mode === "owner"));
    const rest = peers.filter((peer) => peer.mode === "peer");
    assert.equal(rest.length, 2);
    await waitFor(() => rest.every((peer) => peer.status().ownerConnected));
  });
});
