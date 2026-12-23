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
    effects: [], strokesIncludedInLayout: false, pluginData: {} as Fake,
    setPluginData(key: string, value: string) { node.pluginData[key] = value; },
    getPluginData: (key: string) => node.pluginData[key] ?? "",
    getPluginDataKeys: () => Object.keys(node.pluginData),
    resizeWithoutConstraints(width: number, height: number) { node.resize(width, height); },
    clone() { const copy = make(node.type, `${node.id}c`, { name: node.name, x: node.x, y: node.y }); node.parent.appendChild(copy); return copy; },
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
const newStyle = (kind: string) => {
  const style: Fake = { id: `S:${kind}`, type: kind.toUpperCase(), remove() { figma.styles[kind] = figma.styles[kind].filter((item: Fake) => item !== style); } };
  figma.styles[kind].push(style);
  return style;
};
let shapes = 0;
const shape = (type: string) => () => {
  shapes += 1;
  const node = make(type, `new:${shapes}`);
  figma.currentPage.appendChild(node);
  return node;
};

let startedWithSkip: boolean | undefined;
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
    viewport: { scrollAndZoomIntoView() {}, center: { x: 1, y: 2 }, zoom: 0.5 },
    ui: { postMessage: (message: Fake) => posts.push(message), resize: (...size: number[]) => posts.push({ size }) },
    root: { name: "", children: [] }, currentPage: { id: "", name: "", selection: [] },
    getNodeByIdAsync: async (id: string) => { await sleep(delays[id] ?? 0); return nodes[id] ?? null; },
    getStyleByIdAsync: async () => null,
    loadFontAsync: async (font: Fake) => { if (missingFonts.has(`${font.family} ${font.style}`)) throw new Error("no font"); },
    createFrame: shape("FRAME"), createText: shape("TEXT"), createLine: shape("LINE"),
    createRectangle: shape("RECTANGLE"), createEllipse: shape("ELLIPSE"), createSection: shape("SECTION"),
    createImage: (bytes: Uint8Array) => ({ hash: `hash${bytes.length}` }),
    createComponentFromNode: (node: Fake) => { node.type = "COMPONENT"; return node; },
    createPaintStyle: () => newStyle("Paint"), createTextStyle: () => newStyle("Text"),
    createEffectStyle: () => newStyle("Effect"), createGridStyle: () => newStyle("Grid"),
    createPage: () => { const added = page("0:9", "New Page", []); figma.root.children.push(added); return added; },
    setCurrentPageAsync: async (next: Fake) => { figma.currentPage = next; },
    group: (list: Fake[], parent: Fake) => { const group = make("GROUP", "g:1"); parent.appendChild(group); list.forEach((node) => group.appendChild(node)); return group; },
    ungroup: (group: Fake) => { const list = [...group.children]; list.forEach((node) => group.parent.appendChild(node)); group.remove(); return list; },
    combineAsVariants: (list: Fake[], parent: Fake) => { const set = make("COMPONENT_SET", "s:1"); parent.appendChild(set); list.forEach((node) => set.appendChild(node)); return set; },
    getLocalPaintStylesAsync: styleApi("Paint"), getLocalTextStylesAsync: styleApi("Text"),
    getLocalEffectStylesAsync: styleApi("Effect"), getLocalGridStylesAsync: styleApi("Grid"),
    variables: {
      getLocalVariableCollectionsAsync: async () => figma.collections,
      getLocalVariablesAsync: async () => figma.vars,
      getVariableByIdAsync: async (id: string) => figma.vars.find((item: Fake) => item.id === id) ?? null,
      getVariableCollectionByIdAsync: async (id: string) => figma.collections.find((item: Fake) => item.id === id) ?? null,
      createVariableCollection: (name: string) => ({ id: "C:new", name, defaultModeId: "m", modes: [{ modeId: "m", name: "Mode 1" }] }),
      createVariable: (name: string, collection: Fake, resolvedType: string) => ({ id: "V:new", name, resolvedType, variableCollectionId: collection.id, valuesByMode: {} }),
      setBoundVariableForPaint: (paint: Fake, field: string, variable: Fake) => ({ ...paint, boundVariables: { [field]: { type: "VARIABLE_ALIAS", id: variable.id } } })
    }
  };
  reset();
  figma.skipInvisibleInstanceChildren = true; // the default in Dev Mode
  await import("../src/code");
  startedWithSkip = figma.skipInvisibleInstanceChildren;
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

  it("say what a small text result leaves out", async () => {
    const small = await call("scan_text_nodes", { nodeId: "2:1", detail: "minimal" });
    assert.deepEqual(small.results, [{ id: "2:1", characters: "a" }]);
    assert.match(small.omitted, /font, size, color, position/);
    assert.equal((await call("scan_text_nodes", { nodeId: "2:1" })).omitted, undefined);
  });

  it("list every place a text is used, visible or not", async () => {
    const found = await call("scan_text_nodes", { nodeId: "1:1", detail: "minimal" });
    assert.deepEqual(found.results, [{ id: "1:2", characters: "Ara" }, { id: "1:3", characters: "Ara", hidden: true }]);
  });

  it("say when the canvas shows a text in another case", async () => {
    nodes["2:1"].textCase = "UPPER";
    nodes["2:2"].textCase = MIXED;
    nodes["2:3"].textCase = "ORIGINAL";
    for (const detail of ["minimal", "compact"]) {
      const { results } = await call("scan_text_nodes", { pageIds: ["0:2"], detail });
      assert.deepEqual(results.map((entry: Fake) => entry.textCase), ["UPPER", "mixed", undefined]);
    }
  });

  it("name the page when only the open page was searched", async () => {
    const found = await call("search_nodes", { query: "2:" });
    assert.deepEqual([found.count, found.searched], [0, { scope: "page", id: "0:1", name: "One" }]);
    assert.equal((await call("search_nodes", { nodeId: "2:1" })).searched, undefined);
    assert.equal((await call("get_fonts")).searched.id, "0:1");
    assert.equal((await call("get_annotations")).searched.id, "0:1");
  });

  it("say how much includeHidden: false left out", async () => {
    const found = await call("scan_text_nodes", { includeHidden: false });
    assert.deepEqual([ids(found), found.hiddenSkipped], [["1:2"], 2]);
    assert.equal((await call("scan_text_nodes")).hiddenSkipped, undefined);
    nodes["1:3"].fontName = ELZA;
    assert.deepEqual((await call("get_fonts", { nodeId: "1:1" })).used, [INTER, ELZA]);
    const visible = await call("get_fonts", { nodeId: "1:1", includeHidden: false });
    assert.deepEqual([visible.used, visible.hiddenSkipped], [[INTER], 1]);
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

  it("see hidden instance layers even where Figma skips them by default (Dev Mode)", async () => {
    assert.equal(startedWithSkip, false);
    one.appendChild(make("INSTANCE", "3:1", {}, [text("3:2", "seen"), text("3:3", "unseen", { visible: false })]));
    const found = await call("scan_text_nodes", { nodeId: "3:1" });
    assert.deepEqual(found.results.map((entry: Fake) => [entry.id, entry.hidden]), [["3:2", undefined], ["3:3", true]]);
  });

  it("report a node that failed next to a limit, and stop at the time budget", async () => {
    const found = await call("scan_text_nodes", { nodeIds: ["9:9", "2:1", "2:2"], limit: 1 });
    assert.deepEqual([ids(found), found.truncated, found.errors[0].nodeId, found.nextOffset], [["2:1"], true, "9:9", 1]);
    one.loadAsync = () => sleep(1100);
    const partial = await call("scan_text_nodes", { scope: "document", timeBudgetMs: 1 });
    assert.deepEqual([partial.reason, partial.skippedPages], ["timeBudget", [{ id: "0:2", name: "Two", reason: "time budget spent" }]]);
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

  it("say that Figma is not connected when a node's page does not load", async () => {
    const original = figma.getNodeByIdAsync;
    figma.getNodeByIdAsync = async () => { throw new Error(LOAD_ERROR); };
    try {
      await assert.rejects(call("get_node", { nodeId: "9:9" }), /node 9:9.*not connected to Figma's servers.*node id may also not exist/);
    } finally {
      figma.getNodeByIdAsync = original;
    }
  });

  it("report a hidden window, and explain a failed read with it after one attempt", async () => {
    const original = figma.getNodeByIdAsync;
    let calls = 0;
    figma.getNodeByIdAsync = async () => { calls += 1; throw new Error(LOAD_ERROR); };
    try {
      await figma.ui.onmessage({ type: "window-visibility", hidden: true });
      assert.equal(posts.at(-1)?.payload.figmaWindow, "hidden");
      await assert.rejects(call("get_node", { nodeId: "9:9" }), /covered by other windows, minimized.*to the front/);
      assert.equal(calls, 1);
    } finally {
      figma.getNodeByIdAsync = original;
      await figma.ui.onmessage({ type: "window-visibility", hidden: false });
    }
    assert.equal(posts.at(-1)?.payload.figmaWindow, "visible");
  });

  it("send a status when the window (re)connects", async () => {
    await figma.ui.onmessage({ type: "ui-ready" });
    assert.equal(posts.at(-1)?.payload.fileName, "File");
  });
});

describe("read tools: nothing is left out silently", () => {
  it("mark a node hidden by a parent that is not in the answer", async () => {
    const tree = await call("get_node", { nodeId: "1:5" });
    assert.deepEqual([tree.visible, tree.hidden], [true, true]);
    assert.equal((await call("get_node", { nodeId: "1:2" })).hidden, undefined);
    nodes["1:4"].visible = false;
    assert.equal((await call("measure_spacing", { nodeIds: ["1:2", "1:5"] })).nodes[1].hidden, true);
  });

  it("say what detail minimal leaves out", async () => {
    nodes["1:1"].fills = [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }];
    const [small] = await call("get_nodes_info", { nodeIds: ["1:1"], detail: "minimal" });
    assert.deepEqual([small.styles, /styles, layout/.test(small.omitted)], [undefined, true]);
    const [full] = await call("get_nodes_info", { nodeIds: ["1:1"] });
    assert.deepEqual([full.styles.fills, full.omitted], [["#ff0000"], undefined]);
  });

  it("return every selected node, not only the first", async () => {
    one.selection = [nodes["1:1"], nodes["1:4"]];
    assert.deepEqual((await call("get_design_context")).map((tree: Fake) => tree.id), ["1:1", "1:4"]);
    assert.deepEqual((await call("get_selection")).map((tree: Fake) => tree.id), ["1:1", "1:4"]);
    for (const id of ["1:1", "1:4"]) nodes[id].exportAsync = async () => new Uint8Array([1]);
    assert.deepEqual((await call("get_screenshot")).exports.map((item: Fake) => item.nodeId), ["1:1", "1:4"]);
    one.selection = [nodes["1:1"]];
    assert.equal((await call("get_design_context")).id, "1:1");
    one.selection = [];
    assert.equal((await call("get_design_context")).id, "0:1");
    await assert.rejects(call("measure_spacing"), /Nothing is selected/);
  });

  it("point to prototype links inside the node", async () => {
    nodes["1:2"].reactions = [{ trigger: { type: "ON_CLICK" } }];
    const frame = await call("get_reactions", { nodeId: "1:1" });
    assert.deepEqual([frame.reactions, frame.nodesInsideWithReactions], [[], [{ nodeId: "1:2", nodeName: "1:2" }]]);
    const link = await call("get_reactions", { nodeId: "1:2" });
    assert.deepEqual([link.reactions.length, link.nodesInsideWithReactions], [1, undefined]);
  });

  it("say that searched fonts come from the open page only", async () => {
    const found = await call("search_design_system", { types: ["font"] });
    assert.deepEqual([found.results.font.map((font: Fake) => font.name), found.fontsFrom], [["Inter Regular"], { scope: "page", id: "0:1", name: "One" }]);
    assert.equal((await call("search_design_system", { types: ["page"] })).fontsFrom, undefined);
  });

  it("collect the whole library, and say which pages are missing", async () => {
    two.appendChild(make("COMPONENT_SET", "5:1", { name: "Button" }, [make("COMPONENT", "5:2", { name: "size=l" })]));
    one.loadAsync = async () => { throw new Error("cannot load"); };
    figma.collections = [{ id: "C:1", name: "Theme", defaultModeId: "m", modes: [{ modeId: "m", name: "Light" }] }];
    const library = await call("get_libraries", { nodeId: "1:1" });
    assert.deepEqual([library.components[0].variants[0].name, library.componentsTruncated, library.componentsSkippedPages[0].id], ["size=l", true, "0:1"]);
    assert.deepEqual([library.fonts.used, library.metadata.fileName, library.variables.collections[0].name], [[INTER], "File", "Theme"]);
    assert.deepEqual(Object.keys(await call("export_tokens")), ["styles", "variables"]);
  });

  it("flag a variant list that was cut", async () => {
    two.appendChild(make("COMPONENT_SET", "5:1", {}, Array.from({ length: 101 }, (_, index) => make("COMPONENT", `6:${index}`))));
    const { components } = await call("get_local_components");
    assert.deepEqual([components[0].variantCount, components[0].variants.length, components[0].variantsTruncated], [101, 100, true]);
  });

  it("list every variable used under a node, also ones that cannot be resolved", async () => {
    const alias = (id: string) => ({ type: "VARIABLE_ALIAS", id });
    figma.collections = [{ id: "C:1", name: "Theme", defaultModeId: "m", modes: [{ modeId: "m", name: "Light" }] }];
    figma.vars = [{ id: "V:1", name: "gap", resolvedType: "FLOAT", variableCollectionId: "C:1", remote: true, valuesByMode: { m: 8 } }];
    nodes["1:1"].boundVariables = { itemSpacing: alias("V:1") };
    nodes["1:3"].fills = [{ type: "SOLID", color: { r: 0, g: 0, b: 0 }, boundVariables: { color: alias("V:404") } }];
    const { variables, collections } = await call("get_variable_defs", { nodeId: "1:1" });
    assert.deepEqual([variables[0].values, variables[0].remote, variables[0].collection], [{ Light: 8 }, true, "Theme"]);
    assert.deepEqual([variables[1], collections.length], [{ id: "V:404", unresolved: true }, 1]);
  });

  it("read the document page by page, with an error for a page that does not load", async () => {
    two.loadAsync = async () => { throw new Error("cannot load"); };
    const { fileName, pages } = await call("get_document", { depth: 1 });
    assert.deepEqual([fileName, pages[0].children.length, pages[1].error], ["File", 2, "cannot load"]);
    assert.equal(pages[0].children[0].childCount, 2);
  });

  it("answer the small lookups", async () => {
    assert.deepEqual((await call("get_metadata")).pages, [{ id: "0:1", name: "One" }, { id: "0:2", name: "Two" }]);
    assert.deepEqual(await call("get_pages"), [{ id: "0:1", name: "One" }, { id: "0:2", name: "Two" }]);
    assert.deepEqual(await call("get_viewport"), { center: { x: 1, y: 2 }, zoom: 0.5 });
    const loaded = await call("load_page", { pageId: "0:2" });
    assert.deepEqual([loaded.name, loaded.childCount, loaded.alreadyLoaded, two.loads], ["Two", 3, false, 1]);
    await call("get_node", { nodeId: "2:1", pageId: "0:2" });
    assert.equal(two.loads, 1);
    figma.listAvailableFontsAsync = async () => [{ fontName: ELZA }];
    assert.equal((await call("get_fonts", { includeAvailable: true })).available.length, 1);
    await figma.ui.onmessage({ type: "resize-ui", width: 220, height: 48 });
    assert.deepEqual(posts.at(-1), { size: [220, 48] });
    await assert.rejects(call("nope"), /Unknown command: nope/);
  });

  it("read plugin annotations and mark hidden ones", async () => {
    nodes["1:5"].setPluginData("annotation-1", "old note");
    const { annotations } = await call("get_annotations");
    assert.deepEqual(annotations, [{ nodeId: "1:5", nodeName: "1:5", hidden: true, annotations: [], pluginData: { "annotation-1": "old note" } }]);
  });
});

describe("create tools", () => {
  it("create shapes where and how they were asked for", async () => {
    const frame = await call("create_frame", { parentId: "1:1", name: "Box", x: 5, y: 6, width: 70, height: 80, fillColor: "#ff0000", layoutMode: "VERTICAL", itemSpacing: 4 });
    assert.deepEqual([frame.name, frame.bounds, frame.styles.fills, frame.styles.autoLayout.itemSpacing, nodes[frame.id].parent.id], ["Box", { x: 5, y: 6, width: 70, height: 80 }, ["#ff0000"], 4, "1:1"]);
    const rect = await call("create_rectangle", { cornerRadius: 8 });
    assert.deepEqual([rect.type, rect.bounds.width, rect.styles.cornerRadius], ["RECTANGLE", 240, 8]);
    assert.equal((await call("create_ellipse", { width: 9, height: 9 })).bounds.width, 9);
    const section = await call("create_section", { name: "Flow" });
    assert.deepEqual([section.name, section.bounds.width], ["Flow", 1600]);
    const label = await call("create_text", { text: "Merhaba", width: 90, fontSize: 20 });
    assert.deepEqual([label.characters, label.bounds.width, label.text.fontSize, label.text.fontName], ["Merhaba", 90, 20, INTER]);
    const image = await call("import_image", { imageData: `data:image/png;base64,${Buffer.from("abc").toString("base64")}` });
    assert.equal(image.styles.fills[0].imageHash, "hash3");
    await assert.rejects(call("create_frame", { parentId: "9:9" }), /Node not found/);
    await assert.rejects(call("import_image", { imageData: "" }), /imageData is required/);
  });

  it("refuse padding that would have no effect", async () => {
    const before = one.children.length;
    await assert.rejects(call("create_frame", { paddingTop: 8 }), /paddingTop need auto layout/);
    assert.equal(one.children.length, before);
    nodes["1:1"].layoutMode = "NONE";
    await assert.rejects(call("set_auto_layout", { nodeId: "1:1", itemSpacing: 8 }), /itemSpacing need auto layout/);
    await assert.rejects(call("set_auto_layout", { nodeId: "1:2", layoutMode: "VERTICAL" }), /does not support auto layout/);
  });

  it("create one frame per screen", async () => {
    const result = await call("create_screen_frames", { projectName: "P", sectionName: "All", columns: 2, screens: [{ key: "a", title: "A", route: "/a", type: "page" }, { key: "b" }, { key: "c", width: 100, height: 50 }] });
    assert.deepEqual(result.screens.map((item: Fake) => [item.key, item.figmaName, item.x, item.y]), [["a", "01 A", 0, 0], ["b", "02 b", 1600, 0], ["c", "03 c", 0, 1184]]);
    assert.deepEqual([nodes[result.screens[0].figmaNodeId].pluginData.route, nodes[result.sectionId].width], ["/a", 3200]);
    await assert.rejects(call("create_screen_frames", { screens: [] }), /screens array/);
  });

  it("generate a screen from every element type", async () => {
    const types = ["text", "rectangle", "imagePlaceholder", "ellipse", "button", "input", "card", "frame"];
    const { screen, created } = await call("generate_screen", { name: "S", elements: types.map((type) => ({ type, key: type, text: `t-${type}`, children: type === "card" ? [{ type: "text", text: "inner" }] : undefined })) });
    assert.deepEqual(created.map((item: Fake) => item.key), types);
    assert.deepEqual(created.map((item: Fake) => item.type), ["TEXT", "RECTANGLE", "RECTANGLE", "ELLIPSE", "FRAME", "FRAME", "FRAME", "FRAME"]);
    const texts = (await call("scan_text_nodes", { nodeId: screen.id })).results.map((entry: Fake) => entry.characters).sort();
    assert.deepEqual(texts, ["inner", "t-button", "t-imagePlaceholder", "t-input", "t-text"]);
    await call("generate_screen", { screenKey: "k", parentId: "1:1", name: "Reused", width: 50, backgroundColor: "#000000", elements: [{ type: "text", text: "x" }] });
    assert.deepEqual([nodes["1:1"].name, nodes["1:1"].width, nodes["1:1"].children.length], ["Reused", 50, 3]);
    await assert.rejects(call("generate_screen", { elements: [] }), /non-empty/);
  });

  it("label diagram edges", async () => {
    const boxes = [{ id: "a", label: "A", x: 0, y: 0 }, { id: "b", label: "B", x: 300, y: 0 }];
    const { edges, nodeMap } = await call("generate_diagram", { nodes: boxes, edges: [{ from: "a", to: "b", label: "yes" }] });
    assert.deepEqual([nodes[edges[0].labelId].characters, Object.keys(nodeMap)], ["yes", ["a", "b"]]);
    await assert.rejects(call("generate_diagram", { nodes: [{ label: "no id" }] }), /requires an id/);
  });
});

describe("change tools", () => {
  it("change position, size, visibility, lock, rotation and blend mode", async () => {
    Object.assign(nodes["1:1"], { locked: false, rotation: 0, blendMode: "NORMAL", constraints: { horizontal: "MIN", vertical: "MIN" }, cornerRadius: 0, topLeftRadius: 0 });
    const target = { nodeId: "1:1" };
    await call("move_nodes", { ...target, x: 7 });
    await call("resize_nodes", { ...target, width: 33 });
    await call("set_visible", { ...target, visible: false });
    await call("lock_nodes", target);
    await call("rotate_nodes", { ...target, rotation: 45 });
    await call("set_blend_mode", { ...target, blendMode: "MULTIPLY" });
    await call("set_constraints", { ...target, vertical: "STRETCH" });
    await call("set_corner_radius", { ...target, topLeftRadius: 4 });
    await call("set_effects", { ...target, effects: [{ type: "DROP_SHADOW", color: "#00000080" }] });
    await call("rename_node", { ...target, name: "Renamed" });
    const node = nodes["1:1"];
    assert.deepEqual([node.x, node.y, node.width, node.height, node.visible, node.locked, node.rotation, node.blendMode, node.name], [7, 200, 33, 10, false, true, 45, "MULTIPLY", "Renamed"]);
    assert.deepEqual([node.constraints, node.topLeftRadius, node.cornerRadius], [{ horizontal: "MIN", vertical: "STRETCH" }, 4, 0]);
    assert.deepEqual([node.effects[0].offset, node.effects[0].blendMode, Math.round(node.effects[0].color.a * 255)], [{ x: 0, y: 0 }, "NORMAL", 128]);
    await call("unlock_nodes", target);
    assert.equal(node.locked, false);
    await call("set_fills", { ...target, color: "#00ff00", mode: "append" });
    assert.equal(node.fills.length, 1);
  });

  it("say so when nothing or only a part could be changed", async () => {
    nodes["1:1"].cornerRadius = 0;
    await assert.rejects(call("set_corner_radius", { nodeId: "1:2", cornerRadius: 4 }), /set_corner_radius changed nothing. 1:2: Node does not support corner radius/);
    const part = await call("set_corner_radius", { nodeIds: ["1:1", "1:2"], cornerRadius: 4 });
    assert.deepEqual([part.count, part.failed, part.results[1].ok], [1, 1, false]);
    assert.equal((await call("set_opacity", { nodeId: "1:1", opacity: 1 })).failed, undefined);
    await assert.rejects(call("set_corner_radius", { nodeId: "1:1", topLeftRadius: 4 }), /does not support topLeftRadius/);
    for (const command of ["move_nodes", "resize_nodes", "set_constraints", "set_corner_radius"]) {
      await assert.rejects(call(command, { nodeId: "1:1" }), /is required/, command);
    }
    await assert.rejects(call("set_opacity", { opacity: 1 }), /nodeId or nodeIds is required/);
  });

  it("clone, reparent, group and ungroup", async () => {
    const copy = await call("clone_node", { nodeId: "1:2", parentId: "1:4", x: 3, y: 4 });
    assert.deepEqual([nodes[copy.id].parent.id, copy.bounds.x, copy.bounds.y], ["1:4", 3, 4]);
    await call("reparent_nodes", { nodeIds: ["1:2"], parentId: "1:4" });
    assert.equal(nodes["1:2"].parent.id, "1:4");
    await assert.rejects(call("group_nodes", { nodeIds: ["2:1"] }), /At least two/);
    const group = await call("group_nodes", { nodeIds: ["2:1", "2:2"], name: "G" });
    assert.deepEqual([group.name, group.children.length], ["G", 2]);
    await assert.rejects(call("ungroup_nodes", { nodeIds: ["g:1", "2:3"] }), /2:3 is not a GROUP/);
    assert.equal(nodes["g:1"].removed, false, "checked before anything is ungrouped");
    const { results } = await call("ungroup_nodes", { nodeIds: ["g:1"] });
    assert.deepEqual(results[0].children.map((child: Fake) => child.id), ["2:1", "2:2"]);
  });

  it("align and distribute on every side", async () => {
    const place = () => ["2:1", "2:2", "2:3"].forEach((id, index) => Object.assign(nodes[id], { x: index * index * 20, y: index * 30, width: 10 * (index + 1) }));
    const xs = () => ["2:1", "2:2", "2:3"].map((id) => nodes[id].x);
    const all = { nodeIds: ["2:1", "2:2", "2:3"] };
    for (const [align, expected] of [["right", [100, 90, 80]], ["centerX", [50, 45, 40]]] as const) {
      place();
      await call("align_distribute", { ...all, align });
      assert.deepEqual(xs(), expected, align);
    }
    for (const [align, y] of [["top", 0], ["centerY", 30], ["bottom", 60]] as const) {
      place();
      await call("align_distribute", { ...all, align });
      assert.deepEqual([nodes["2:1"].y, nodes["2:3"].y], [y, y], align);
    }
    place();
    await call("align_distribute", { ...all, distribute: "horizontal" });
    assert.deepEqual(xs(), [0, 35, 80]);
    await call("align_distribute", { ...all, distribute: "vertical", spacing: 5 });
    assert.deepEqual(["2:1", "2:2", "2:3"].map((id) => nodes[id].y), [0, 15, 30]);
    await assert.rejects(call("align_distribute", all), /align or distribute is required/);
    await assert.rejects(call("align_distribute", { align: "left" }), /No nodes selected/);
  });

  it("measure the children of one node, and leave overlaps out on request", async () => {
    const { pairs, union } = await call("measure_spacing", { nodeId: "1:1", includeOverlaps: false });
    assert.deepEqual([pairs.length, "overlaps" in pairs[0], union.x], [1, false, 100]);
  });

  it("number, prefix and rename with a pattern", async () => {
    await call("batch_rename_nodes", { nodeIds: ["2:1", "2:2"], pattern: "^2:", replacement: "n", prefix: "p-", suffix: "-s", numbered: true, start: 5 });
    assert.deepEqual([nodes["2:1"].name, nodes["2:2"].name], ["p-n1-s 5", "p-n2-s 6"]);
  });

  it("export in the asked format", async () => {
    let settings: Fake = {};
    nodes["1:1"].exportAsync = async (value: Fake) => { settings = value; return new Uint8Array([104, 105]); };
    const { exports } = await call("get_screenshot", { nodeId: "1:1", format: "jpg", scale: 2 });
    assert.deepEqual([exports[0].base64, settings], ["aGk=", { format: "JPG", constraint: { type: "SCALE", value: 2 } }]);
    assert.equal((await call("export_frames_to_pdf", { nodeIds: ["1:1"] })).exports[0].format, "PDF");
  });
});

describe("styles, variables, pages and components", () => {
  it("create, update and delete styles", async () => {
    const paint = await call("create_paint_style", { name: "Brand", color: "#ff0000", description: "d" });
    assert.deepEqual([paint.paints, paint.description], [["#ff0000"], "d"]);
    const typo = await call("create_text_style", { name: "Body", fontSize: 14, lineHeight: 20 });
    assert.deepEqual([typo.fontName, typo.lineHeight], [INTER, { unit: "PIXELS", value: 20 }]);
    await assert.rejects(call("create_text_style", { name: "x", fontFamily: "Elza", fontStyle: "Bold" }), /not available/);
    assert.equal((await call("create_effect_style", { name: "Shadow", effects: [{ type: "DROP_SHADOW", color: "#000000" }] })).effects[0].radius, 0);
    assert.equal((await call("create_grid_style", { name: "Grid", count: 12 })).layoutGrids[0].count, 12);
    assert.deepEqual((await call("update_paint_style", { styleId: paint.id, color: "#0000ff" })).paints, ["#0000ff"]);
    await assert.rejects(call("update_paint_style", { styleId: "S:404", color: "#0000ff" }), /Paint style not found/);
    await assert.rejects(call("update_paint_style", { styleId: paint.id }), /Nothing to update/);
    assert.equal((await call("delete_style", { styleId: paint.id })).deleted, true);
    assert.deepEqual((await call("get_styles")).paintStyles, []);
    await assert.rejects(call("delete_style", { styleId: paint.id }), /Style not found/);
  });

  it("create collections, modes and variables, set values and delete", async () => {
    assert.equal((await call("create_variable_collection", { name: "Theme" })).name, "Theme");
    const collection: Fake = { id: "C:1", name: "Theme", defaultModeId: "m", modes: [{ modeId: "m", name: "Light" }], addMode(name: string) { collection.modes.push({ modeId: "d", name }); return "d"; } };
    figma.collections = [collection];
    assert.equal((await call("add_variable_mode", { collectionId: "C:1", modeName: "Dark" })).addedModeId, "d");
    assert.deepEqual([(await call("create_variable", { name: "gap", type: "number" })).resolvedType, (await call("create_variable", { name: "c" })).resolvedType], ["FLOAT", "COLOR"]);
    const values: Fake = {};
    const variable = (id: string, name: string, resolvedType: string) => ({ id, name, resolvedType, variableCollectionId: "C:1", valuesByMode: values, setValueForMode: (mode: string, value: unknown) => { values[mode] = value; }, remove() { figma.vars = []; } });
    figma.vars = [variable("V:1", "bg", "COLOR"), variable("V:2", "on", "BOOLEAN"), variable("V:3", "twice", "FLOAT"), variable("V:4", "twice", "FLOAT")];
    await call("set_variable_value", { variableId: "V:1", modeName: "Dark", value: "#ffffff80" });
    assert.equal(Math.round(values.d.a * 255), 128);
    await call("set_variable_value", { variableId: "V:2", value: "false" });
    assert.equal(values.m, false);
    await assert.rejects(call("set_variable_value", { variableName: "twice", value: 1 }), /2 variables are named/);
    await assert.rejects(call("delete_variable", { variableName: "nope" }), /Variable not found/);
    await assert.rejects(call("delete_variable", {}), /variableId or variableName/);
    assert.equal((await call("delete_variable", { variableId: "V:1" })).deleted, true);
  });

  it("bind a number to a layout field", async () => {
    figma.vars = [{ id: "V:2", name: "gap", resolvedType: "FLOAT", variableCollectionId: "C:1", valuesByMode: {} }];
    const bound: unknown[] = [];
    nodes["1:1"].setBoundVariable = (field: string, variable: Fake) => bound.push([field, variable.id]);
    await call("bind_variable_to_node", { nodeId: "1:1", variableId: "V:2", field: "itemSpacing" });
    assert.deepEqual(bound, [["itemSpacing", "V:2"]]);
    await assert.rejects(call("bind_variable_to_node", { nodeId: "1:4", variableId: "V:2", field: "itemSpacing" }), /does not support variable binding/);
  });

  it("add, open and delete pages", async () => {
    assert.equal((await call("add_page", { name: "Third" })).name, "Third");
    assert.equal(figma.currentPage.id, "0:9");
    await call("navigate_to_page", { pageName: "Two" });
    assert.equal(figma.currentPage.id, "0:2");
    await assert.rejects(call("navigate_to_page", { pageId: "7:7" }), /Page not found: 7:7/);
    await assert.rejects(call("navigate_to_page", {}), /pageId or pageName/);
    let removed = "";
    two.remove = () => { removed = two.id; };
    await call("delete_page", { pageId: "0:2" });
    assert.deepEqual([removed, figma.currentPage.id], ["0:2", "0:1"]);
    figma.root.children = [one];
    await assert.rejects(call("delete_page", { pageId: "0:1" }), /only page/);
  });

  it("make components, combine, swap and detach", async () => {
    assert.equal((await call("create_component", { nodeId: "1:1", name: "Card" })).type, "COMPONENT");
    await assert.rejects(call("create_component_set", { nodeIds: ["1:1", "1:4"] }), /1:4 is FRAME, not COMPONENT/);
    nodes["1:4"].type = "COMPONENT";
    const set = await call("create_component_set", { nodeIds: ["1:1", "1:4"], name: "Cards" });
    assert.deepEqual([set.name, set.children.length], ["Cards", 2]);
    nodes["s:1"].defaultVariant = nodes["1:4"];
    let swapped = "";
    const instance = make("INSTANCE", "3:1", { swapComponent: (component: Fake) => { swapped = component.id; }, detachInstance: () => make("FRAME", "3:9") });
    one.appendChild(instance);
    await call("swap_component", { instanceId: "3:1", componentId: "s:1" });
    assert.equal(swapped, "1:4");
    await assert.rejects(call("swap_component", { nodeId: "3:1", componentId: "2:1" }), /must point to a component/);
    await assert.rejects(call("detach_instance", { nodeId: "2:1" }), /must point to an INSTANCE/);
    assert.equal((await call("detach_instance", { nodeId: "3:1" })).id, "3:9");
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
