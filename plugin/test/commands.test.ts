// Tests for plugin/src/code.ts: the real command handler against a fake `figma` that enforces
// the Plugin API rules the commands depend on (selection per page, read-only style ids, ...).

import assert from "node:assert/strict";
import { before, beforeEach, describe, it } from "node:test";
import { resetPageState } from "../src/pages";

type Fake = Record<string, any>;
const MIXED = Symbol("mixed");
const ELZA = { family: "Elza", style: "Bold" };
const INTER = { family: "Inter", style: "Regular" };
const LOAD_ERROR = "Unable to establish connection to Figma after 10 seconds. Please check your internet connection.";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const posts: Fake[] = [];
let nodes: Record<string, Fake> = {};
let missingFonts = new Set<string>();
let delays: Record<string, number> = {};
let one: Fake;
let two: Fake;
let figma: Fake;

const descendants = (node: Fake): Fake[] => (node.children || []).flatMap((child: Fake) => [child, ...descendants(child)]);
/** What a search sees: with the global setting on, hidden layers inside instances are gone. */
const searchable = (node: Fake, inInstance = node.type === "INSTANCE"): Fake[] => (node.children || [])
  .filter((child: Fake) => !(figma.skipInvisibleInstanceChildren && inInstance && child.visible === false))
  .flatMap((child: Fake) => [child, ...searchable(child, inInstance || child.type === "INSTANCE")]);

function make(type: string, id: string, props: Fake = {}, children: Fake[] = []): Fake {
  const node: Fake = {
    id, type, name: id, x: 0, y: 0, width: 10, height: 10, visible: true, opacity: 1, parent: null, removed: false,
    fills: [], strokes: [], strokeWeight: 1, children: [],
    remove() {
      node.removed = true;
      descendants(node).forEach((child) => { child.removed = true; });
      node.parent.children = node.parent.children.filter((child: Fake) => child !== node);
    },
    resize(width: number, height: number) { node.width = width; node.height = height; },
    appendChild(child: Fake) { this.insertChild(node.children.length, child); },
    insertChild(index: number, child: Fake) {
      // Figma counts positions before the node leaves its old place.
      const old = node.children.indexOf(child);
      if (child.parent) child.parent.children = child.parent.children.filter((item: Fake) => item !== child);
      node.children.splice(old >= 0 && old < index ? index - 1 : index, 0, child);
      child.parent = node;
    },
    findAll: (accept: (node: Fake) => boolean) => searchable(node).filter(accept),
    findAllWithCriteria: ({ types }: { types: string[] }) => searchable(node).filter((child) => types.includes(child.type)),
    ...props
  };
  Object.defineProperty(node, "absoluteBoundingBox", {
    enumerable: true,
    get() {
      let { x, y } = node;
      for (let parent = node.parent; parent && parent.type !== "PAGE"; parent = parent.parent) { x += parent.x; y += parent.y; }
      return { x, y, width: node.width, height: node.height };
    }
  });
  for (const child of children) node.appendChild(child);
  nodes[id] = node;
  return node;
}

const text = (id: string, characters: string, props: Fake = {}) =>
  make("TEXT", id, { characters, fontName: INTER, fontSize: 12, textStyleId: "", ...props });

function page(id: string, name: string, children: Fake[]) {
  let selection: Fake[] = [];
  const result = make("PAGE", id, { name, loads: 0, loadAsync: async () => { result.loads += 1; } }, children);
  Object.defineProperty(result, "selection", {
    get: () => selection,
    set: (list: Fake[]) => {
      for (const node of list) {
        let top = node;
        while (top.parent) top = top.parent;
        if (top !== result) throw new Error("in set_selection: The selection of a page can only include nodes in that page");
      }
      selection = list;
    }
  });
  return result;
}

function reset() {
  posts.length = 0;
  nodes = {};
  missingFonts = new Set(["Elza Bold"]);
  delays = {};
  one = page("0:1", "One", [
    make("FRAME", "1:1", { name: "İşletme", x: 100, y: 200 }, [text("1:2", "Ara"), text("1:3", "Ara", { visible: false })]),
    make("FRAME", "1:4", { name: "IŞIK", x: 50, y: 400, visible: false }, [text("1:5", "Gizli")])
  ]);
  two = page("0:2", "Two", [text("2:1", "a"), text("2:2", "b"), text("2:3", "c")]);
  Object.assign(figma, {
    root: { id: "0:0", name: "File", type: "DOCUMENT", children: [one, two] },
    currentPage: one,
    skipInvisibleInstanceChildren: false,
    styles: { Paint: [], Text: [], Effect: [], Grid: [] },
    collections: [],
    vars: []
  });
  resetPageState();
}

const styleApi = (kind: string) => async () => figma.styles[kind];
let shapes = 0;
const shape = (type: string) => () => {
  shapes += 1;
  const node = make(type, `new:${shapes}`);
  figma.currentPage.appendChild(node);
  return node;
};

let counter = 0;
async function raw(command: string, params: Fake = {}) {
  counter += 1;
  const id = `r${counter}`;
  await figma.ui.onmessage({ id, command, params });
  return posts.find((post) => post.id === id) as Fake;
}
async function call(command: string, params: Fake = {}) {
  const answer = await raw(command, params);
  if (!answer.ok) throw new Error(answer.error);
  return JSON.parse(JSON.stringify(answer.result));
}
const ids = (result: Fake) => result.results.map((entry: Fake) => entry.id);

before(async () => {
  (globalThis as Fake).__html__ = "";
  figma = (globalThis as Fake).figma = {
    showUI() {}, on() {}, commitUndo() {},
    viewport: { scrollAndZoomIntoView() {} },
    ui: { postMessage: (message: Fake) => posts.push(message), resize() {} },
    root: { name: "", children: [] }, currentPage: { id: "", name: "", selection: [] },
    getNodeByIdAsync: async (id: string) => { await sleep(delays[id] ?? 0); return nodes[id] ?? null; },
    getStyleByIdAsync: async () => null,
    loadFontAsync: async (font: Fake) => { if (missingFonts.has(`${font.family} ${font.style}`)) throw new Error("no font"); },
    createFrame: shape("FRAME"), createText: shape("TEXT"), createLine: shape("LINE"),
    getLocalPaintStylesAsync: styleApi("Paint"), getLocalTextStylesAsync: styleApi("Text"),
    getLocalEffectStylesAsync: styleApi("Effect"), getLocalGridStylesAsync: styleApi("Grid"),
    variables: {
      getLocalVariableCollectionsAsync: async () => figma.collections,
      getLocalVariablesAsync: async () => figma.vars,
      getVariableByIdAsync: async (id: string) => figma.vars.find((item: Fake) => item.id === id) ?? null,
      getVariableCollectionByIdAsync: async (id: string) => figma.collections.find((item: Fake) => item.id === id) ?? null,
      createVariable: (name: string, collection: Fake, resolvedType: string) => ({ id: "V:new", name, resolvedType, variableCollectionId: collection.id, valuesByMode: {} }),
      setBoundVariableForPaint: (paint: Fake, field: string, variable: Fake) => ({ ...paint, boundVariables: { [field]: { type: "VARIABLE_ALIAS", id: variable.id } } })
    }
  };
  reset();
  await import("../src/code");
});
beforeEach(reset);

describe("search tools", () => {
  it("search every node in nodeIds, list a match once, and say which root it came from", async () => {
    const found = await call("scan_text_nodes", { nodeIds: ["1:1", "1:2", "2:1"] });
    assert.deepEqual(ids(found), ["1:2", "1:3", "2:1"]);
    assert.deepEqual(found.results.map((entry: Fake) => entry.rootId), ["1:1", "1:1", "2:1"]);
    assert.equal(found.truncated, false);
    assert.deepEqual(ids(await call("scan_text_nodes", { nodeId: "1:2", nodeIds: ["2:1"] })), ["1:2", "2:1"]);
    assert.deepEqual(ids(await call("search_nodes", { nodeIds: ["2:1"], query: "2" })), ["2:1"]);
    assert.deepEqual(ids(await call("scan_nodes_by_types", { nodeIds: ["2:1"], types: ["TEXT"] })), ["2:1"]);
  });

  it("report truncation exactly, on a node, the open page and the last page", async () => {
    for (const where of [{ nodeId: "0:2" }, { pageIds: ["0:2"] }]) {
      const cut = await call("scan_text_nodes", { ...where, limit: 2 });
      assert.deepEqual([cut.truncated, cut.reason, cut.nextOffset], [true, "limit", 2]);
      const rest = await call("scan_text_nodes", { ...where, limit: 2, offset: 2 });
      assert.deepEqual([ids(rest), rest.truncated], [["2:3"], false]);
      assert.equal((await call("scan_text_nodes", { ...where, limit: 3 })).truncated, false, "exactly limit matches");
    }
    assert.equal((await call("scan_text_nodes", { limit: 1 })).truncated, true);
    assert.equal((await call("search_nodes", { pageIds: ["0:2"], query: "2:", limit: 1 })).truncated, true);
  });

  it("continue across nodes and pages with nextOffset without losing or repeating a match", async () => {
    for (const where of [{ nodeIds: ["1:1", "2:1", "2:2"] }, { scope: "document" }]) {
      const all = ids(await call("scan_text_nodes", where));
      const seen: string[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const part: Fake = await call("scan_text_nodes", { ...where, limit: 1, offset });
        seen.push(...ids(part));
        offset = part.nextOffset;
      }
      assert.deepEqual(seen, all);
    }
  });

  it("match Turkish letters in any case", async () => {
    for (const query of ["işletme", "İşletme", "İŞLETME"]) assert.deepEqual(ids(await call("search_nodes", { query })), ["1:1"], query);
    for (const query of ["ışık", "IŞIK", "Işık"]) assert.deepEqual(ids(await call("search_nodes", { query })), ["1:4"], query);
  });

  it("mark text that is hidden itself or by a parent, and leave it out on request", async () => {
    const found = await call("scan_text_nodes", {});
    assert.deepEqual(found.results.map((entry: Fake) => [entry.id, entry.hidden ?? false]), [["1:2", false], ["1:3", true], ["1:5", true]]);
    assert.deepEqual(ids(await call("scan_text_nodes", { includeHidden: false })), ["1:2"]);
  });

  it("offer a small text result and distinct texts", async () => {
    assert.deepEqual((await call("scan_text_nodes", { nodeId: "2:1", detail: "minimal" })).results, [{ id: "2:1", characters: "a" }]);
    const distinct = await call("scan_text_nodes", { unique: true, detail: "minimal" });
    assert.deepEqual(distinct.results.map((entry: Fake) => [entry.characters, entry.count]), [["Ara", 2], ["Gizli", 1]]);
  });

  it("say where a match is", async () => {
    const [entry] = (await call("scan_text_nodes", { nodeId: "1:2" })).results;
    assert.deepEqual([entry.page, entry.parentId, entry.absoluteBounds.x, entry.absoluteBounds.y], ["0:1", "1:1", 100, 200]);
  });

  it("refuse unknown types, accept lower case, and report missing pages and nodes", async () => {
    assert.deepEqual(ids(await call("scan_nodes_by_types", { types: ["frame"] })), ["1:1", "1:4"]);
    await assert.rejects(call("search_nodes", { types: ["FRAMEE"] }), /Unknown node type: FRAMEE/);
    const pages = await call("scan_text_nodes", { pageIds: ["0:2", "99:99"] });
    assert.deepEqual([pages.count, pages.truncated, pages.reason, pages.skippedPages[0].id], [3, true, "pageNotFound", "99:99"]);
    const some = await call("scan_text_nodes", { nodeIds: ["2:1", "9:9"] });
    assert.deepEqual([some.count, some.truncated, some.errors[0].nodeId], [1, true, "9:9"]);
    await assert.rejects(call("scan_text_nodes", { nodeId: "9:9" }), /Node not found/);
    await assert.rejects(call("scan_text_nodes", { nodeId: "2:1", pageIds: ["0:2"] }), /not both/);
  });

  it("skip hidden instance layers without leaking the global setting into other requests", async () => {
    one.appendChild(make("INSTANCE", "3:1", {}, [text("3:2", "seen"), text("3:3", "unseen", { visible: false })]));
    delays = { "3:1": 5, "1:1": 20 };
    const [skipping, normal] = await Promise.all([
      call("scan_text_nodes", { nodeId: "3:1", skipInvisibleInstanceChildren: true }),
      call("scan_text_nodes", { nodeIds: ["3:1"] }),
      call("scan_text_nodes", { nodeId: "1:1", skipInvisibleInstanceChildren: true })
    ]);
    assert.deepEqual(ids(skipping), ["3:2"]);
    assert.deepEqual(ids(normal), ["3:2", "3:3"]);
    assert.equal(figma.skipInvisibleInstanceChildren, false);
  });
});

describe("read tools", () => {
  it("return readable nodes next to an error for the others", async () => {
    const [good, bad] = await call("get_nodes_info", { nodeIds: ["1:1", "9:9"], depth: 0 });
    assert.equal(good.id, "1:1");
    assert.deepEqual([bad.nodeId, /not found/.test(bad.error)], ["9:9", true]);
    await assert.rejects(call("get_nodes_info", { nodeIds: ["9:9"] }), /not found/);
    nodes["1:1"].exportAsync = async () => new Uint8Array([1]);
    const { exports } = await call("get_screenshot", { nodeIds: ["9:9", "1:1"] });
    assert.deepEqual(exports.map((entry: Fake) => [entry.nodeId, Boolean(entry.base64), Boolean(entry.error)]), [["9:9", false, true], ["1:1", true, false]]);
  });

  it("mark children left out by depth", async () => {
    const tree = await call("get_design_context", { nodeId: "0:1", depth: 1, detail: "minimal" });
    assert.equal(tree.children[0].childCount, 2);
    assert.equal((await call("get_design_context", { nodeId: "1:2", depth: 0 })).childCount, undefined);
  });

  it("load no page unless components are searched, and survive a page that does not load", async () => {
    figma.styles.Paint = [{ id: "S:1", name: "Marka", type: "PAINT", paints: [] }];
    const styles = await call("search_design_system", { types: ["paintStyle"] });
    assert.deepEqual([styles.count, one.loads + two.loads], [1, 0]);
    two.appendChild(make("COMPONENT", "5:1", { name: "Button" }));
    two.appendChild(make("COMPONENT", "5:2", { name: "Button 2" }));
    one.loadAsync = async () => { throw new Error("cannot load"); };
    const found = await call("search_design_system", { types: ["component"], limit: 1 });
    assert.deepEqual([found.count, found.matches.component, found.truncated, found.skippedPages[0].id], [1, 2, true, "0:1"]);
  });

  it("measure between different parents in page coordinates", async () => {
    nodes["1:4"].visible = true;
    const { pairs } = await call("measure_spacing", { nodeIds: ["1:2", "1:5"] });
    assert.deepEqual([pairs[0].verticalGap, pairs[0].alignmentDelta.left], [190, -50]);
  });

  it("list the fonts of mixed text", async () => {
    text("1:9", "ab", { fontName: MIXED, getStyledTextSegments: () => [{ fontName: ELZA }, { fontName: INTER }] });
    one.appendChild(nodes["1:9"]);
    assert.deepEqual((await call("get_fonts", { nodeId: "1:9" })).used, [ELZA, INTER]);
  });

  it("read Figma's own annotations with their category", async () => {
    nodes["1:1"].annotations = [{ label: "44px", categoryId: "c1" }];
    figma.annotations = { getAnnotationCategoriesAsync: async () => [{ id: "c1", label: "Development" }] };
    const { annotations } = await call("get_annotations", {});
    assert.deepEqual(annotations, [{ nodeId: "1:1", nodeName: "İşletme", annotations: [{ label: "44px", categoryId: "c1", category: "Development" }] }]);
  });

  it("describe text styles completely", async () => {
    figma.styles.Text = [{ id: "S:2", name: "xl", type: "TEXT", fontName: INTER, fontSize: 30, lineHeight: { unit: "PIXELS", value: 36 }, letterSpacing: { unit: "PERCENT", value: -2 }, textCase: "ORIGINAL", textDecoration: "UNDERLINE", paragraphSpacing: 0 }];
    const [style] = (await call("get_styles")).textStyles;
    assert.deepEqual([style.lineHeight.value, style.letterSpacing.value, style.textCase, style.textDecoration], [36, -2, undefined, "UNDERLINE"]);
  });

  it("follow variable aliases to a value per mode", async () => {
    const alias = (id: string) => ({ type: "VARIABLE_ALIAS", id });
    figma.collections = [
      { id: "C:1", name: "Theme", defaultModeId: "l", modes: [{ modeId: "l", name: "Light" }, { modeId: "d", name: "Dark" }] },
      { id: "C:2", name: "Primitives", defaultModeId: "v", modes: [{ modeId: "v", name: "Value" }] }
    ];
    figma.vars = [
      { id: "V:1", name: "text-primary", resolvedType: "COLOR", variableCollectionId: "C:1", valuesByMode: { l: alias("V:2"), d: { r: 1, g: 1, b: 1, a: 1 } } },
      { id: "V:2", name: "slate/900", resolvedType: "COLOR", variableCollectionId: "C:2", valuesByMode: { v: { r: 15 / 255, g: 23 / 255, b: 42 / 255, a: 1 } } },
      { id: "V:3", name: "loop", resolvedType: "COLOR", variableCollectionId: "C:2", valuesByMode: { v: alias("V:3") } }
    ];
    const { variables } = await call("get_variable_defs");
    assert.deepEqual(variables[0].values, { Light: { value: "#0f172a", alias: ["slate/900"], mode: "Value" }, Dark: "#ffffff" });
    assert.equal(variables[2].values.Value.unresolved, "V:3", "a loop ends");
  });

  it("name the possible causes when a node's page does not load", async () => {
    const original = figma.getNodeByIdAsync;
    figma.getNodeByIdAsync = async () => { throw new Error(LOAD_ERROR); };
    try {
      await assert.rejects(call("get_node", { nodeId: "9:9" }), /node id does not exist.*very large.*lost its connection/);
    } finally {
      figma.getNodeByIdAsync = original;
    }
  });

  it("send a status when the window (re)connects", async () => {
    await figma.ui.onmessage({ type: "ui-ready" });
    assert.equal(posts.at(-1)?.payload.fileName, "File");
  });
});

describe("write tools", () => {
  const paintStyle = (id: string, name: string) => ({ id, name, type: "PAINT", paints: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }] });

  it("rename a style without touching its color, and pick it by id only", async () => {
    const first = paintStyle("S:1", "Taken");
    const second = paintStyle("S:2", "Old");
    figma.styles.Paint = [first, second];
    await call("update_paint_style", { styleId: "S:2", name: "Taken" });
    assert.deepEqual([first.name, second.name, second.paints[0].color], ["Taken", "Taken", { r: 1, g: 0, b: 0 }]);
    await assert.rejects(call("delete_style", { name: "Taken" }), /2 styles are named/);
    await call("update_paint_style", { styleId: "S:1", opacity: 0.5 });
    assert.deepEqual(first.paints[0], { type: "SOLID", color: { r: 1, g: 0, b: 0 }, opacity: 0.5 });
  });

  it("never guess a variable collection, mode or page", async () => {
    const collection = (id: string, name: string) => ({ id, name, defaultModeId: "m", modes: [{ modeId: "m", name: "Light" }], addMode() { throw new Error("must not be called"); } });
    figma.collections = [collection("C:1", "First"), collection("C:2", "Second")];
    await assert.rejects(call("create_variable", { collectionName: "Nope", name: "x" }), /not found: Nope/);
    await assert.rejects(call("add_variable_mode", { collectionName: "Nope", modeName: "Dark" }), /not found: Nope/);
    await assert.rejects(call("create_variable", { name: "x" }), /Give collectionId/);
    const set: unknown[] = [];
    figma.vars = [{ id: "V:1", name: "gap", resolvedType: "FLOAT", variableCollectionId: "C:2", valuesByMode: {}, setValueForMode: (...args: unknown[]) => set.push(args) }];
    await assert.rejects(call("set_variable_value", { variableName: "gap", modeName: "Dark", value: 1 }), /Mode "Dark" not found/);
    await call("set_variable_value", { variableName: "gap", modeName: "Light", value: "8" });
    assert.deepEqual(set, [["m", 8]]);

    await call("rename_page", { pageId: "0:2", name: "One", newName: "New" });
    assert.deepEqual([one.name, two.name], ["One", "New"]);
    one.name = two.name = "———";
    await assert.rejects(call("delete_page", { name: "———" }), /2 pages are named/);
  });

  it("keep the font of existing text or change nothing", async () => {
    const node = nodes["1:2"];
    node.fontName = ELZA;
    await assert.rejects(call("set_text", { nodeId: "1:2", text: "new" }), /"Elza Bold".*not available/);
    assert.deepEqual([node.characters, node.fontName], ["Ara", ELZA]);
    missingFonts.clear();
    Object.assign(node, { fontName: MIXED, getRangeAllFontNames: () => [ELZA, INTER] });
    await call("set_text", { nodeId: "1:2", text: "new" });
    assert.deepEqual([node.characters, node.fontName], ["new", MIXED]);
    missingFonts.add("Nope Bold");
    const before = one.children.length;
    await assert.rejects(call("create_text", { text: "x", fontFamily: "Nope", fontStyle: "Bold" }), /not available/);
    assert.equal(one.children.length, before);
  });

  it("replace only the matched part, and report texts it could not change", async () => {
    const node = nodes["1:2"];
    const edits: string[] = [];
    Object.assign(node, {
      characters: "a-1 b-22",
      insertCharacters(at: number, value: string, style: string) { edits.push(`+${at}${value}${style}`); node.characters = node.characters.slice(0, at) + value + node.characters.slice(at); },
      deleteCharacters(start: number, end: number) { edits.push(`-${start}:${end}`); node.characters = node.characters.slice(0, start) + node.characters.slice(end); }
    });
    nodes["1:5"].characters = "c-3";
    nodes["1:5"].fontName = ELZA;
    const result = await call("find_replace_text", { find: "([a-z])-(\\d+)", replace: "$2$1$$", regex: true });
    assert.equal(node.characters, "1a$ 22b$");
    assert.equal(node.characters, "a-1 b-22".replace(/([a-z])-(\d+)/g, "$2$1$$"), "same as String.replace");
    assert.equal(edits[0], "+822b$BEFORE");
    assert.deepEqual([result.count, result.errors[0].nodeId, nodes["1:5"].characters], [1, "1:5", "c-3"]);
  });

  it("change nodes on another page without a selection error", async () => {
    const result = await call("set_opacity", { nodeIds: ["2:1"], opacity: 0.5 });
    assert.deepEqual([result.results[0].ok, nodes["2:1"].opacity], [true, 0.5]);
  });

  it("use the async setters for styles and reactions", async () => {
    const calls: unknown[] = [];
    const node = nodes["1:1"];
    Object.defineProperty(node, "fillStyleId", { get: () => "", set() { throw new Error("read-only"); } });
    Object.defineProperty(node, "reactions", { get: () => [], set() { throw new Error("read-only"); } });
    node.setFillStyleIdAsync = async (id: string) => calls.push(id);
    node.setReactionsAsync = async (list: unknown[]) => calls.push(list.length);
    figma.styles.Paint = [paintStyle("S:1", "Marka")];
    figma.styles.Text = [{ id: "S:9", name: "Marka", type: "TEXT", fontName: INTER }];
    await assert.rejects(call("apply_style_to_node", { nodeId: "1:1", styleName: "Marka" }), /2 styles are named/);
    await call("apply_style_to_node", { nodeId: "1:1", styleName: "Marka", styleType: "fill" });
    await call("set_reactions", { nodeId: "1:1", reactions: [{}] });
    await call("remove_reactions", { nodeId: "1:1" });
    assert.deepEqual(calls, ["S:1", 1, 0]);
    await assert.rejects(call("set_reactions", { nodeId: "1:1" }), /reactions is required/);
  });

  it("bind a color variable to the paint", async () => {
    figma.collections = [{ id: "C:1", name: "Theme", defaultModeId: "m", modes: [] }];
    figma.vars = [
      { id: "V:1", name: "brand", resolvedType: "COLOR", variableCollectionId: "C:1", valuesByMode: {} },
      { id: "V:2", name: "gap", resolvedType: "FLOAT", variableCollectionId: "C:1", valuesByMode: {} }
    ];
    await call("bind_variable_to_node", { nodeId: "1:1", variableName: "brand" });
    assert.equal(nodes["1:1"].fills[0].boundVariables.color.id, "V:1");
    await assert.rejects(call("bind_variable_to_node", { nodeId: "1:1", variableName: "gap" }), /needs a COLOR variable/);
  });

  it("read short colors right and refuse impossible ones", async () => {
    await call("set_fills", { nodeId: "1:1", color: "#f00f" });
    assert.deepEqual(nodes["1:1"].fills, [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }]);
    await call("set_fills", { nodeId: "1:1", color: "#0f08" });
    assert.deepEqual([nodes["1:1"].fills[0].color, Math.round(nodes["1:1"].fills[0].opacity * 255)], [{ r: 0, g: 1, b: 0 }, 136]);
    await assert.rejects(call("set_fills", { nodeId: "1:1", color: "#12345" }), /Invalid color/);
  });

  it("change only what was asked for", async () => {
    const node = nodes["1:1"];
    node.strokes = [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }];
    await call("set_strokes", { nodeId: "1:1", strokeWeight: 3 });
    assert.deepEqual([node.strokes[0].color.r, node.strokeWeight], [1, 3]);
    await assert.rejects(call("set_fills", { nodeId: "1:1" }), /color is required/);
    node.effects = [{ type: "LAYER_BLUR" }];
    await assert.rejects(call("set_effects", { nodeId: "1:1" }), /effects is required/);
    assert.equal(node.effects.length, 1);
  });

  it("apply auto layout to every node given", async () => {
    nodes["1:1"].layoutMode = nodes["1:4"].layoutMode = "NONE";
    await call("set_auto_layout", { nodeIds: ["1:1", "1:4"], layoutMode: "VERTICAL" });
    assert.deepEqual([nodes["1:1"].layoutMode, nodes["1:4"].layoutMode], ["VERTICAL", "VERTICAL"]);
  });

  it("align nodes of different parents on the page", async () => {
    await call("align_distribute", { nodeIds: ["1:2", "1:5"], align: "left" });
    assert.deepEqual([nodes["1:2"].absoluteBoundingBox.x, nodes["1:5"].absoluteBoundingBox.x], [50, 50]);
  });

  it("reorder, delete nested nodes and rename literally", async () => {
    const order = () => two.children.map((node: Fake) => node.id).join();
    await call("reorder_nodes", { nodeId: "2:1", order: "bringForward" });
    assert.equal(order(), "2:2,2:1,2:3");
    await call("reorder_nodes", { nodeId: "2:2", order: "bringToFront" });
    assert.equal(order(), "2:1,2:3,2:2");
    await call("reorder_nodes", { nodeId: "2:2", order: "sendToBack" });
    assert.equal(order(), "2:2,2:1,2:3");
    nodes["2:1"].name = "a.b.c";
    await call("batch_rename_nodes", { nodeIds: ["2:1"], pattern: ".", replacement: "/", regex: false });
    assert.equal(nodes["2:1"].name, "a/b/c");
    nodes["1:2"].remove = () => { if (nodes["1:2"].removed) throw new Error("node does not exist"); };
    assert.equal((await call("delete_nodes", { nodeIds: ["1:1", "1:2"] })).count, 2);
  });

  it("draw diagram lines towards their target and leave nothing behind on a bad edge", async () => {
    const boxes = [{ id: "a", label: "a", x: 0, y: 0 }, { id: "b", label: "b", x: 300, y: 300 }];
    const before = one.children.length;
    await assert.rejects(call("generate_diagram", { nodes: boxes, edges: [{ from: "a", to: "x" }] }), /unknown node/);
    assert.equal(one.children.length, before);
    await call("generate_diagram", { nodes: boxes, edges: [{ from: "a", to: "b" }] });
    const line = Object.values(nodes).find((node) => node.type === "LINE") as Fake;
    assert.equal(Math.round(line.rotation), -45);
  });

  it("write only the layout grid fields Figma accepts", async () => {
    nodes["1:1"].layoutGrids = [];
    await call("set_layout_grid", { nodeId: "1:1", pattern: "GRID", sectionSize: 4 });
    assert.deepEqual(Object.keys(nodes["1:1"].layoutGrids[0]).sort(), ["color", "pattern", "sectionSize", "visible"]);
    await call("set_layout_grid", { nodeId: "1:1", alignment: "STRETCH", margin: 16 });
    assert.deepEqual([nodes["1:1"].layoutGrids[0].sectionSize, nodes["1:1"].layoutGrids[0].offset], [undefined, 16]);
  });
});
