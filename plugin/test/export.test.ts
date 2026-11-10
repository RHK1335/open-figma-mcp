// Tests for plugin/src/export.ts (multi-node export).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { exportNodes } from "../src/export";

const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/**
 * Fake nodes whose exportAsync only settles once `releaseAt` exports are in flight, like a host
 * that resolves exports on a later frame. Exporting one node at a time never gets there.
 */
function gatedNodes(count: number, releaseAt = count) {
  let inFlight = 0;
  let maxInFlight = 0;
  const waiting: Array<() => void> = [];
  const nodes = Array.from({ length: count }, (_, index) => ({
    id: `1:${index}`,
    name: `icon-${index}`,
    width: 24,
    height: 24,
    exportAsync(settings: any) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<Uint8Array>((resolve) => {
        waiting.push(() => {
          inFlight -= 1;
          resolve(new TextEncoder().encode(`<svg id="${index}" format="${settings.format}"/>`));
        });
        if (waiting.length >= releaseAt) waiting.splice(0).forEach((release) => release());
      });
    }
  }));
  return { nodes, maxInFlight: () => maxInFlight };
}

function withTimeout<T>(promise: Promise<T>, ms: number) {
  return Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms))]);
}

describe("exportNodes", () => {
  it("starts all exports together, so frame-gated exports finish", async () => {
    const { nodes, maxInFlight } = gatedNodes(5);
    const result = await withTimeout(exportNodes(nodes, "SVG", 1, encode), 1000);
    assert.equal(result.length, 5);
    assert.equal(maxInFlight(), 5);
    assert.deepEqual(result.map((entry) => entry.nodeId), ["1:0", "1:1", "1:2", "1:3", "1:4"]);
    assert.equal(Buffer.from(result[2].base64!, "base64").toString(), '<svg id="2" format="SVG"/>');
    assert.equal(result[0].width, 24);
  });

  it("keeps a failing node from failing the batch", async () => {
    const ok = { id: "1:1", name: "ok", exportAsync: async () => new Uint8Array([60, 115, 118, 103, 47, 62]) };
    const broken = { id: "1:2", name: "broken", exportAsync: async () => { throw new Error("cannot export"); } };
    const result = await exportNodes([ok, broken, ok], "SVG", 1, encode);
    assert.equal(result[0].base64, "PHN2Zy8+");
    assert.equal(result[1].error, "cannot export");
    assert.equal(result[1].base64, undefined);
    assert.equal(result[2].base64, "PHN2Zy8+");
  });

  it("exports large selections in waves of 25", async () => {
    // 30 nodes: the first wave settles at 25 in flight, the second at 5.
    const first = gatedNodes(25);
    const second = gatedNodes(5);
    const result = await withTimeout(exportNodes([...first.nodes, ...second.nodes], "SVG", 1, encode), 1000);
    assert.equal(result.length, 30);
    assert.equal(first.maxInFlight(), 25);
    assert.equal(second.maxInFlight(), 5);
  });

  it("control: the old one-at-a-time loop stalls on the same fake host", async () => {
    const { nodes } = gatedNodes(3);
    const sequential = (async () => {
      for (const node of nodes) await node.exportAsync({ format: "SVG" });
    })();
    await assert.rejects(withTimeout(sequential, 200), /timed out/);
  });

  it("passes a scale constraint for raster formats only", async () => {
    const seen: any[] = [];
    const node = { id: "1:1", name: "n", exportAsync: async (settings: any) => { seen.push(settings); return new Uint8Array(); } };
    await exportNodes([node], "PNG", 2, encode);
    await exportNodes([node], "SVG", 2, encode);
    assert.deepEqual(seen[0], { format: "PNG", constraint: { type: "SCALE", value: 2 } });
    assert.deepEqual(seen[1], { format: "SVG", constraint: undefined });
  });
});
