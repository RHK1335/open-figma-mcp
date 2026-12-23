// Tests for server/src/index.ts through a real MCP client: argument checks and files on disk.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { WebSocket } from "ws";

const PDF = Buffer.from("%PDF fake").toString("base64");
const dir = mkdtempSync(path.join(tmpdir(), "open-figma-mcp-"));
const seen: any[] = [];
const client = new Client({ name: "test", version: "1" });
let plugin: any;

before(async () => {
  const port = await new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "server/src/index.ts"],
    env: { ...process.env, FIGMA_MCP_PORT: String(port), FIGMA_MCP_EXPORT_DIR: dir, FIGMA_MCP_REGISTRY_PATH: path.join(dir, "registry.json") } as Record<string, string>,
    stderr: "ignore"
  }));
  plugin = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((resolve) => plugin.on("open", resolve));
  plugin.send(JSON.stringify({ type: "register", role: "plugin" }));
  sendStatus("Admin", "Cover");
  plugin.on("message", (raw: { toString(): string }) => {
    const { id, command, params } = JSON.parse(raw.toString());
    seen.push(params);
    const ids: string[] = params.nodeIds ?? [params.nodeId];
    const exports = ids.map((nodeId) => (nodeId === "1:2" ? { nodeId, error: "export failed" } : { nodeId, base64: PDF }));
    if (ids[0] === "9:9") return plugin.send(JSON.stringify({ id, ok: false, error: "Node not found: 9:9" }));
    const result = /screenshot|pdf/.test(command) ? { exports }
      : command === "create_screen_frames" ? { projectName: params.projectName, screens: params.screens.map((screen: any, index: number) => ({ ...screen, index, figmaNodeId: screen.key === "gone" ? "9:9" : `7:${index}` })) }
        : { command };
    plugin.send(JSON.stringify({ id, ok: true, result }));
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
});

after(async () => {
  plugin?.close();
  await client.close();
  rmSync(dir, { recursive: true, force: true });
});

function sendStatus(fileName: string, pageName: string) {
  plugin.send(JSON.stringify({ type: "plugin_status", payload: { fileName, pageId: "0:1", pageName, selectionCount: 0 } }));
}

async function call(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args }) as any;
  return { error: result.isError === true, text: result.content[0].text as string, source: result.content[1]?.text as string | undefined };
}

describe("arguments", () => {
  it("accepts ids in URL form everywhere", async () => {
    await call("figma_load_page", { pageId: "2-4" });
    assert.equal(seen.at(-1).pageId, "2:4");
    await call("figma_scan_text_nodes", { pageIds: ["2-4"], limit: 1 });
    assert.deepEqual(seen.at(-1).pageIds, ["2:4"]);
  });

  it("refuses empty lists, bad colors and arguments a tool does not have", async () => {
    const before = seen.length;
    for (const [name, args] of [
      ["figma_get_design_context", { nodeIds: [] }],
      ["figma_set_fills", { nodeId: "1:1", color: "#12345" }],
      ["figma_find_replace_text", { nodeIds: ["1:1"], find: "a", replace: "b" }],
      ["figma_scan_text_nodes", { unique: true }],
      ["figma_scan_text_nodes", { skipInvisibleInstanceChildren: true }],
      ["figma_save_screenshots", { items: [{ nodeId: "1:1", outputPath: "c.png", sclae: 2 }] }],
      ["figma_create_screen_frames", { screens: [{ key: "a", title: "A", widht: 2 }] }]
    ] as const) assert.equal((await call(name, args)).error, true, name);
    assert.equal(seen.length, before, "nothing reached the plugin");
    assert.equal((await call("figma_set_fills", { nodeId: "1:1", color: "#f00f" })).error, false);
  });

  it("answers in compact JSON", async () => {
    assert.equal((await call("figma_get_metadata", {})).text, '{"command":"get_metadata"}');
  });
});

describe("files", () => {
  it("PDF export keeps numbering, names the failed node and leaves base64 out", async () => {
    const { text } = await call("figma_export_frames_to_pdf", { nodeIds: ["1:1", "1:2", "1:3"], outputPath: "out" });
    const body = JSON.parse(text);
    assert.deepEqual(body.written.map((item: any) => [item.nodeId, path.basename(item.path)]), [["1:1", "frame-01.pdf"], ["1:3", "frame-03.pdf"]]);
    assert.deepEqual(body.failed.map((item: any) => [item.nodeId, item.error]), [["1:2", "export failed"]]);
    assert.equal(text.includes(PDF), false);
  });

  it("one failing screenshot does not stop the others", async () => {
    const { text } = await call("figma_save_screenshots", {
      items: [{ nodeId: "1:1", outputPath: "a.pdf" }, { nodeId: "1:1", outputPath: "a.pdf" }, { nodeId: "1:1", outputPath: "../x.pdf" }, { nodeId: "1:3", outputPath: "b.pdf" }]
    });
    const body = JSON.parse(text);
    assert.deepEqual(body.results.map((item: any) => item.success), [true, false, false, true]);
    assert.match(body.results[1].error, /EEXIST/);
    assert.match(body.results[2].error, /outside the allowed/);
    assert.deepEqual(readdirSync(dir).filter((file) => /^[ab]\./.test(file)), ["a.pdf", "b.pdf"]);
  });
});

describe("which file an answer comes from", () => {
  it("is named in every answer from Figma, and follows the connected file", async () => {
    for (const [name, args] of [
      ["figma_get_metadata", {}], ["figma_scan_text_nodes", { limit: 1 }], ["figma_set_fills", { nodeId: "1:1", color: "#fff" }],
      ["figma_export_frames_to_pdf", { nodeIds: ["1:1"] }], ["figma_save_screenshots", { items: [{ nodeId: "1:1", outputPath: "named.pdf" }] }]
    ] as const) assert.equal((await call(name, args)).source, 'Figma file: "Admin", open page: "Cover" (0:1)', name);
    sendStatus("Pos", "Login");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.match((await call("figma_get_metadata", {})).source ?? "", /"Pos".*"Login"/);
    assert.equal(JSON.parse((await call("figma_status", {})).text).bridge.lastPluginStatus.fileName, "Pos");
  });
});

describe("screen registry", () => {
  const registry = path.join(dir, "registry.json");

  it("saves created screens and finds them by key", async () => {
    assert.deepEqual(JSON.parse((await call("figma_get_screen_registry", {})).text).registry.screens, []);
    const created = await call("figma_create_screen_frames", { projectName: "P", screens: [{ key: "Ürün Listesi", title: "Ürün" }, { key: "gone", title: "Gone" }] });
    assert.equal(JSON.parse(created.text).created, 2);
    assert.equal(JSON.parse(readFileSync(registry, "utf8")).projectName, "P");
    const found = await call("figma_get_screen", { screenKey: "ürün-listesi" });
    assert.deepEqual([JSON.parse(found.text).screen.figmaNodeId, JSON.parse(found.text).node, /"Pos"/.test(found.source ?? "")], ["7:0", { command: "get_node" }, true]);
    assert.match(JSON.parse((await call("figma_get_screen", { screenKey: "gone" })).text).warning, /Node not found: 9:9/);
    await call("figma_get_design_context", { screenKey: "Ürün Listesi" });
    assert.equal(seen.at(-1).nodeId, "7:0");
    await call("figma_create_frame", { screenKey: "Ürün Listesi" });
    assert.equal(seen.at(-1).parentId, "7:0");
    const missing = await call("figma_get_design_context", { screenKey: "yok" });
    assert.deepEqual([missing.error, /No screen registered/.test(missing.text)], [true, true]);
  });

  it("does not mistake a broken file for an empty registry", async () => {
    writeFileSync(registry, "{ broken");
    const result = await call("figma_get_screen_registry", {});
    assert.deepEqual([result.error, /not valid JSON/.test(result.text)], [true, true]);
    assert.match(JSON.parse((await call("figma_status", {})).text).registry.error, /not valid JSON/);
    assert.equal(readFileSync(registry, "utf8"), "{ broken");
  });
});
