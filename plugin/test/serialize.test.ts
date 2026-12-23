// Unit tests for plugin/src/serialize.ts using fake Figma nodes.
// Run: npm test   (node:test through tsx)

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { createContext, gradientHandles, serializeNode, serializePaints, serializeTree, summarizeComponent } from "../src/serialize";

const MIXED = Symbol("mixed");

// ---------------------------------------------------------------------------
// Fake Figma environment

type Fake = Record<string, any>;

function rgb(hex: string) {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255 };
}

function alias(id: string) {
  return { type: "VARIABLE_ALIAS", id };
}

function solid(hex: string, extra: Fake = {}) {
  return { type: "SOLID", color: rgb(hex), opacity: 1, blendMode: "NORMAL", visible: true, ...extra };
}

/** Attach children (sets parent pointers) and return the parent. */
function link<T extends Fake>(parent: T, children: Fake[]): T {
  parent.children = children;
  for (const child of children) child.parent = parent;
  return parent;
}

function node(type: string, id: string, name: string, props: Fake = {}): Fake {
  return { id, name, type, x: 0, y: 0, width: 10, height: 10, visible: true, locked: false, parent: null, ...props };
}

/** Frame-like defaults as the Plugin API reports them for a plain frame. */
function frameProps(props: Fake = {}): Fake {
  return {
    fills: [],
    strokes: [],
    strokeWeight: 1,
    strokeAlign: "INSIDE",
    dashPattern: [],
    opacity: 1,
    blendMode: "PASS_THROUGH",
    rotation: 0,
    cornerRadius: 0,
    cornerSmoothing: 0,
    effects: [],
    fillStyleId: "",
    strokeStyleId: "",
    effectStyleId: "",
    gridStyleId: "",
    clipsContent: false,
    layoutMode: "NONE",
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    itemSpacing: 0,
    primaryAxisAlignItems: "MIN",
    counterAxisAlignItems: "MIN",
    layoutWrap: "NO_WRAP",
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    layoutGrow: 0,
    layoutAlign: "INHERIT",
    layoutPositioning: "AUTO",
    minWidth: null,
    maxWidth: null,
    minHeight: null,
    maxHeight: null,
    boundVariables: {},
    componentPropertyReferences: null,
    getPluginData: () => "",
    ...props
  };
}

function textProps(props: Fake = {}): Fake {
  return {
    fills: [solid("#ffffff")],
    strokes: [],
    opacity: 1,
    blendMode: "PASS_THROUGH",
    effects: [],
    fillStyleId: "",
    strokeStyleId: "",
    effectStyleId: "",
    textStyleId: "",
    fontName: { family: "Inter", style: "Medium" },
    fontSize: 14,
    fontWeight: 500,
    lineHeight: { unit: "AUTO" },
    letterSpacing: { unit: "PERCENT", value: 0 },
    textAlignHorizontal: "LEFT",
    textAlignVertical: "TOP",
    textCase: "ORIGINAL",
    textDecoration: "NONE",
    textAutoResize: "WIDTH_AND_HEIGHT",
    paragraphSpacing: 0,
    paragraphIndent: 0,
    textTruncation: "DISABLED",
    maxLines: null,
    leadingTrim: "NONE",
    layoutSizingHorizontal: "HUG",
    layoutSizingVertical: "HUG",
    layoutGrow: 0,
    layoutAlign: "INHERIT",
    layoutPositioning: "AUTO",
    boundVariables: {},
    getPluginData: () => "",
    ...props
  };
}

type Calls = { variable: Record<string, number>; style: Record<string, number>; collection: Record<string, number> };
let calls: Calls;

const VARIABLES: Record<string, Fake> = {
  "VariableID:layer1": { name: "Layer/layer1", key: "k-layer1", remote: true, resolvedType: "COLOR", variableCollectionId: "VariableCollectionId:colors" },
  "VariableID:selected": { name: "Interaction/interaction-selected", key: "k-sel", remote: true, resolvedType: "COLOR", variableCollectionId: "VariableCollectionId:colors" },
  "VariableID:border-primary": { name: "Border/border-primary", key: "k-bp", remote: true, resolvedType: "COLOR", variableCollectionId: "VariableCollectionId:colors" },
  "VariableID:border-focus": { name: "Border/border-focus", key: "k-bf", remote: true, resolvedType: "COLOR", variableCollectionId: "VariableCollectionId:colors" },
  "VariableID:radius-none": { name: "Radius/none", key: "k-r0", remote: true, resolvedType: "FLOAT", variableCollectionId: "VariableCollectionId:sizes" },
  "VariableID:space-12": { name: "Spacing/12", key: "k-s12", remote: false, resolvedType: "FLOAT", variableCollectionId: "VariableCollectionId:sizes" },
  "VariableID:space-step-8": { name: "8", key: "k-step8", remote: true, resolvedType: "FLOAT", variableCollectionId: "VariableCollectionId:spacing" }
};
const COLLECTIONS: Record<string, Fake> = {
  "VariableCollectionId:colors": { name: "Colors" },
  "VariableCollectionId:sizes": { name: "Sizes" },
  "VariableCollectionId:spacing": { name: "Spacing" }
};
const STYLES: Record<string, Fake> = {
  "S:label-sm": { name: "Label/label-sm", type: "TEXT", key: "k-label-sm", remote: true },
  "S:body": { name: "Body/body-md", type: "TEXT", key: "k-body", remote: false }
};
let NODES: Record<string, Fake> = {};

function installFigma() {
  calls = { variable: {}, style: {}, collection: {} };
  (globalThis as any).figma = {
    mixed: MIXED,
    variables: {
      async getVariableByIdAsync(id: string) {
        calls.variable[id] = (calls.variable[id] || 0) + 1;
        return VARIABLES[id] ? { id, ...VARIABLES[id] } : null;
      },
      async getVariableCollectionByIdAsync(id: string) {
        calls.collection[id] = (calls.collection[id] || 0) + 1;
        return COLLECTIONS[id] ? { id, ...COLLECTIONS[id] } : null;
      }
    },
    async getStyleByIdAsync(id: string) {
      calls.style[id] = (calls.style[id] || 0) + 1;
      return STYLES[id] ? { id, ...STYLES[id] } : null;
    },
    async getNodeByIdAsync(id: string) {
      return NODES[id] || null;
    }
  };
}

// ---------------------------------------------------------------------------
// Fixtures modelled on the live acceptance table

function remoteIconComponent() {
  const set = node("COMPONENT_SET", "9:2035", "shopping_basket", { key: "k-set-basket", remote: true });
  const main = node("COMPONENT", "9:2037", "Style=Outlined", { key: "k-basket", remote: true });
  link(set, [main]);
  return main;
}

function cartSummary() {
  const summary = node("FRAME", "2206:857", "Cart Summary", frameProps({
    layoutMode: "VERTICAL",
    paddingLeft: 8,
    paddingRight: 8,
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "HUG"
  }));
  const row = node("FRAME", "2199:1891", "Cart Total", frameProps({
    strokes: [solid("#4b5563", { boundVariables: { color: alias("VariableID:border-primary") } })],
    strokeWeight: MIXED,
    strokeTopWeight: 0,
    strokeRightWeight: 0,
    strokeBottomWeight: 1,
    strokeLeftWeight: 0,
    layoutMode: "HORIZONTAL",
    paddingTop: 12,
    paddingBottom: 12,
    itemSpacing: 8,
    counterAxisAlignItems: "CENTER",
    layoutSizingHorizontal: "FILL",
    layoutSizingVertical: "HUG",
    layoutAlign: "STRETCH",
    boundVariables: { paddingTop: alias("VariableID:space-12"), paddingBottom: alias("VariableID:space-12") }
  }));
  const main = remoteIconComponent();
  const icon = node("INSTANCE", "2199:1893", "shopping_basket", frameProps({
    width: 16,
    height: 16,
    fills: [],
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "FIXED",
    componentProperties: {},
    async getMainComponentAsync() {
      return main;
    }
  }));
  const label = node("TEXT", "2199:1894", "Cart Total", textProps({
    characters: "Cart Total",
    textStyleId: "S:label-sm",
    textAutoResize: "HEIGHT",
    layoutSizingHorizontal: "FILL",
    layoutSizingVertical: "HUG",
    layoutGrow: 1
  }));
  link(row, [icon, label]);
  link(summary, [row]);
  return { summary, row, icon, label };
}

function selectionItemSet() {
  const set = node("COMPONENT_SET", "2163:1003", "Selection Item", frameProps({
    key: "k-selection-item",
    strokes: [solid("#9747ff")],
    dashPattern: [10, 5],
    componentPropertyDefinitions: {
      State: { type: "VARIANT", defaultValue: "Pressed", variantOptions: ["Default", "Pressed"] },
      Icon: { type: "VARIANT", defaultValue: "Chevron", variantOptions: ["Chevron", "Checkbox", "Radio", "Toggle"] },
      "Show Icon#2229:44": { type: "BOOLEAN", defaultValue: true },
      "Name#2213:6": { type: "TEXT", defaultValue: "Name" },
      "Description#2213:11": { type: "TEXT", defaultValue: "Description" }
    }
  }));
  const throwingDefinitions = (target: Fake) =>
    Object.defineProperty(target, "componentPropertyDefinitions", {
      get() {
        throw new Error("Can only get component property definitions of a component set or non-variant component");
      }
    });
  const defaultVariant = throwingDefinitions(node("COMPONENT", "2163:1004", "State=Default, Icon=Chevron", frameProps({
    key: "k-default",
    fills: [solid("#111827", { boundVariables: { color: alias("VariableID:layer1") } })],
    strokes: [solid("#374151", { boundVariables: { color: alias("VariableID:border-primary") } })],
    strokeWeight: 2,
    strokeAlign: "OUTSIDE",
    cornerRadius: 8,
    layoutMode: "HORIZONTAL",
    paddingTop: 32,
    paddingRight: 32,
    paddingBottom: 32,
    paddingLeft: 32,
    itemSpacing: 24,
    counterAxisAlignItems: "CENTER",
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "HUG",
    variantProperties: { State: "Default", Icon: "Chevron" }
  })));
  const pressedVariant = throwingDefinitions(node("COMPONENT", "2229:3585", "State=Pressed, Icon=Chevron", frameProps({
    key: "k-pressed",
    fills: [
      solid("#111827", { boundVariables: { color: alias("VariableID:layer1") } }),
      solid("#1846ff", { opacity: 0x29 / 255, boundVariables: { color: alias("VariableID:selected") } })
    ],
    strokes: [solid("#60a5fa", { boundVariables: { color: alias("VariableID:border-focus") } })],
    strokeWeight: 2,
    strokeAlign: "OUTSIDE",
    cornerRadius: 8,
    layoutMode: "HORIZONTAL",
    paddingTop: 32,
    paddingRight: 32,
    paddingBottom: 32,
    paddingLeft: 32,
    itemSpacing: 24,
    counterAxisAlignItems: "CENTER",
    layoutSizingHorizontal: "FIXED",
    layoutSizingVertical: "HUG",
    variantProperties: { State: "Pressed", Icon: "Chevron" }
  })));
  const arrow = node("INSTANCE", "2229:3586", "arrow_forward", frameProps({
    width: 24,
    height: 24,
    fills: [solid("#ffffff")],
    componentPropertyReferences: { visible: "Show Icon#2229:44" },
    componentProperties: {},
    async getMainComponentAsync() {
      return null;
    }
  }));
  link(pressedVariant, [arrow]);
  link(set, [defaultVariant, pressedVariant]);
  const page = node("PAGE", "0:1", "Components 🧩", {});
  link(page, [set]);
  return { set, defaultVariant, pressedVariant, arrow };
}

// ---------------------------------------------------------------------------

beforeEach(() => {
  NODES = {};
  installFigma();
});

describe("strokes", () => {
  it("reports per-side weights, align and the bound variable for a bottom-only border", async () => {
    const { row } = cartSummary();
    const out: any = await serializeTree(row, 0, createContext("full"));
    assert.deepEqual(out.styles.strokes, ["#4b5563"]);
    assert.deepEqual(out.styles.stroke, { weights: [0, 0, 1, 0], align: "INSIDE" });
    assert.deepEqual(out.vars.strokes, ["Border/border-primary"]);
    assert.equal(out.vars.paddingTop, "Spacing/12");
  });

  it("reports a uniform outside stroke and dash pattern", async () => {
    const { set, defaultVariant } = selectionItemSet();
    const variant: any = await serializeTree(defaultVariant, 0, createContext("full"));
    assert.deepEqual(variant.styles.stroke, { weight: 2, align: "OUTSIDE" });
    const setOut: any = await serializeTree(set, 0, createContext("full"));
    assert.deepEqual(setOut.styles.stroke, { weight: 1, align: "INSIDE", dash: [10, 5] });
  });

  it("omits stroke geometry when there are no strokes", async () => {
    const plain = node("FRAME", "1:1", "Plain", frameProps());
    const out: any = await serializeTree(plain, 0, createContext("full"));
    assert.equal(out.styles.stroke, undefined);
    assert.equal(out.styles.strokes, undefined);
  });
});

describe("layout", () => {
  it("writes sizing, grow and stretch for auto-layout children", async () => {
    const { summary, row, label, icon } = cartSummary();
    const ctx = createContext("compact");
    const rowOut: any = await serializeTree(row, 0, ctx);
    assert.deepEqual(rowOut.styles.layout, { horizontal: "FILL", vertical: "HUG", align: "STRETCH" });
    assert.deepEqual(rowOut.styles.autoLayout, {
      layoutMode: "HORIZONTAL",
      paddingTop: 12,
      paddingRight: 0,
      paddingBottom: 12,
      paddingLeft: 0,
      itemSpacing: 8,
      primaryAxisAlignItems: "MIN",
      counterAxisAlignItems: "CENTER"
    });
    const labelOut: any = await serializeTree(label, 0, ctx);
    assert.deepEqual(labelOut.styles.layout, { horizontal: "FILL", vertical: "HUG", grow: 1 });
    const iconOut: any = await serializeTree(icon, 0, ctx);
    assert.deepEqual(iconOut.styles.layout, { horizontal: "FIXED", vertical: "FIXED" });
    assert.equal(iconOut.styles.autoLayout, undefined, "no autoLayout block when layoutMode is NONE");
    const summaryOut: any = await serializeTree(summary, 0, ctx);
    assert.deepEqual(summaryOut.styles.layout, { horizontal: "FIXED", vertical: "HUG" });
    assert.equal(summaryOut.styles.autoLayout.layoutMode, "VERTICAL");
    assert.equal(summaryOut.styles.autoLayout.paddingLeft, 8);
  });

  it("writes nothing layout-related for a free-standing non-auto-layout frame", async () => {
    const plain = node("FRAME", "1:1", "Plain", frameProps());
    const out: any = await serializeTree(plain, 0, createContext("full"));
    assert.deepEqual(out.styles, {});
  });

  it("writes wrap details, absolute positioning and min/max only when set", async () => {
    const parent = node("FRAME", "1:1", "Wrap", frameProps({ layoutMode: "HORIZONTAL", layoutWrap: "WRAP", counterAxisSpacing: 6, counterAxisAlignContent: "SPACE_BETWEEN", minWidth: 100 }));
    const child = node("FRAME", "1:2", "Badge", frameProps({ layoutPositioning: "ABSOLUTE", clipsContent: true }));
    link(parent, [child]);
    const out: any = await serializeTree(parent, 1, createContext("full"));
    assert.equal(out.styles.autoLayout.layoutWrap, "WRAP");
    assert.equal(out.styles.autoLayout.counterAxisSpacing, 6);
    assert.equal(out.styles.autoLayout.counterAxisAlignContent, "SPACE_BETWEEN");
    assert.equal(out.styles.layout.minWidth, 100);
    assert.equal(out.styles.layout.maxWidth, undefined);
    assert.equal(out.children[0].styles.layout.positioning, "ABSOLUTE");
    assert.equal(out.children[0].styles.clipsContent, true);
  });
});

describe("components", () => {
  it("describes an instance's remote main component and its set", async () => {
    const { icon } = cartSummary();
    const out: any = await serializeTree(icon, 0, createContext("full"));
    assert.deepEqual(out.component, {
      id: "9:2037",
      name: "Style=Outlined",
      key: "k-basket",
      remote: true,
      set: { id: "9:2035", name: "shopping_basket", key: "k-set-basket" }
    });
    assert.equal(out.componentProperties, undefined, "empty componentProperties are not written");
  });

  it("writes property definitions for a set and variantProperties for a variant, surviving the throwing getter", async () => {
    const { set, pressedVariant } = selectionItemSet();
    const setOut: any = await serializeTree(set, 0, createContext("full"));
    assert.deepEqual(setOut.componentPropertyDefinitions.State, { type: "VARIANT", defaultValue: "Pressed", variantOptions: ["Default", "Pressed"] });
    assert.deepEqual(setOut.componentPropertyDefinitions["Show Icon#2229:44"], { type: "BOOLEAN", defaultValue: true });
    assert.deepEqual(setOut.componentPropertyDefinitions["Name#2213:6"], { type: "TEXT", defaultValue: "Name" });
    assert.equal(setOut.key, "k-selection-item");

    const variantOut: any = await serializeTree(pressedVariant, 1, createContext("full"));
    assert.equal(variantOut.componentPropertyDefinitions, undefined);
    assert.deepEqual(variantOut.variantProperties, { State: "Pressed", Icon: "Chevron" });
    assert.deepEqual(variantOut.children[0].componentPropertyReferences, { visible: "Show Icon#2229:44" });
  });

  it("serializes instance component properties and resolves INSTANCE_SWAP names", async () => {
    const swapTarget = node("COMPONENT", "5:1", "Chevron", {});
    NODES["5:1"] = swapTarget;
    const instance = node("INSTANCE", "6:1", "Selection Item", frameProps({
      componentProperties: {
        State: { type: "VARIANT", value: "Pressed" },
        "Show Icon#2229:44": { type: "BOOLEAN", value: false },
        "Name#2213:6": { type: "TEXT", value: "Kart" },
        "Icon#1:1": { type: "INSTANCE_SWAP", value: "5:1" }
      },
      async getMainComponentAsync() {
        return null;
      }
    }));
    const out: any = await serializeTree(instance, 0, createContext("compact"));
    assert.deepEqual(out.componentProperties, {
      State: { type: "VARIANT", value: "Pressed" },
      "Show Icon#2229:44": { type: "BOOLEAN", value: false },
      "Name#2213:6": { type: "TEXT", value: "Kart" },
      "Icon#1:1": { type: "INSTANCE_SWAP", value: "5:1", name: "Chevron" }
    });
  });

  it("groups variants under their set in summarizeComponent", async () => {
    const { set } = selectionItemSet();
    const summary: any = await summarizeComponent(set);
    assert.equal(summary.name, "Selection Item");
    assert.equal(summary.page, "Components 🧩");
    assert.equal(summary.variantCount, 2);
    assert.deepEqual(summary.variants.map((variant: any) => variant.name), ["State=Default, Icon=Chevron", "State=Pressed, Icon=Chevron"]);
    assert.ok(summary.componentPropertyDefinitions.Icon);
  });
});

describe("variables and styles", () => {
  it("names fill and stroke variables per paint and lists them in refs", async () => {
    const { pressedVariant } = selectionItemSet();
    const out: any = await serializeTree(pressedVariant, 0, createContext("full"));
    assert.deepEqual(out.styles.fills, ["#111827", "#1846ff29"]);
    assert.deepEqual(out.vars.fills, ["Layer/layer1", "Interaction/interaction-selected"]);
    assert.deepEqual(out.vars.strokes, ["Border/border-focus"]);
    assert.deepEqual(out.refs.variables["Layer/layer1"], { collection: "Colors", type: "COLOR", remote: true, id: "VariableID:layer1", key: "k-layer1" });
  });

  it("keeps refs short in compact detail", async () => {
    const { pressedVariant } = selectionItemSet();
    const out: any = await serializeTree(pressedVariant, 0, createContext("compact"));
    assert.deepEqual(out.refs.variables["Border/border-focus"], { collection: "Colors", type: "COLOR", remote: true });
  });

  it("resolves each variable, collection and style only once per request", async () => {
    const { set } = selectionItemSet();
    const { summary } = cartSummary();
    const ctx = createContext("full");
    await serializeTree(set, 2, ctx);
    await serializeTree(summary, 3, ctx);
    for (const count of Object.values(calls.variable)) assert.equal(count, 1);
    for (const count of Object.values(calls.collection)) assert.equal(count, 1);
    for (const count of Object.values(calls.style)) assert.equal(count, 1);
    assert.equal(calls.variable["VariableID:layer1"], 1);
  });

  it("qualifies bare-number variable names with their collection", async () => {
    const frame = node("FRAME", "1:1", "F", frameProps({ layoutMode: "HORIZONTAL", paddingTop: 32, boundVariables: { paddingTop: alias("VariableID:space-step-8") } }));
    const out: any = await serializeTree(frame, 0, createContext("compact"));
    assert.equal(out.vars.paddingTop, "Spacing/8");
    assert.deepEqual(out.refs.variables["Spacing/8"], { name: "8", collection: "Spacing", type: "FLOAT", remote: true });
  });

  it("keeps the raw id when a variable cannot be resolved", async () => {
    const frame = node("FRAME", "1:1", "F", frameProps({ fills: [solid("#000000", { boundVariables: { color: alias("VariableID:missing") } })] }));
    const out: any = await serializeTree(frame, 0, createContext("full"));
    assert.deepEqual(out.vars.fills, ["VariableID:missing"]);
    assert.equal(out.refs, undefined);
  });

  it("collapses four identical radius bindings and writes a bound zero radius", async () => {
    const button = node("COMPONENT", "2229:3539", "Action Button", frameProps({
      cornerRadius: 0,
      boundVariables: {
        topLeftRadius: alias("VariableID:radius-none"),
        topRightRadius: alias("VariableID:radius-none"),
        bottomRightRadius: alias("VariableID:radius-none"),
        bottomLeftRadius: alias("VariableID:radius-none")
      }
    }));
    const out: any = await serializeTree(button, 0, createContext("full"));
    assert.deepEqual(out.vars, { cornerRadius: "Radius/none" });
    assert.equal(out.styles.cornerRadius, 0);
  });

  it("names the text style and writes text details", async () => {
    const { label } = cartSummary();
    const out: any = await serializeTree(label, 0, createContext("full"));
    assert.equal(out.text.textStyle, "Label/label-sm");
    assert.equal(out.text.textAutoResize, "HEIGHT");
    assert.equal(out.text.fontWeight, 500);
    assert.equal(out.text.textAlignVertical, undefined);
    assert.equal(out.text.textCase, undefined);
    assert.deepEqual(out.refs.styles["Label/label-sm"], { type: "TEXT", remote: true, id: "S:label-sm", key: "k-label-sm" });
  });
});

describe("text segments", () => {
  it("returns styled segments instead of only 'mixed'", async () => {
    const text = node("TEXT", "1:1", "Mixed", textProps({
      characters: "Total 12",
      fontName: MIXED,
      fontWeight: MIXED,
      fills: MIXED,
      textStyleId: MIXED,
      getStyledTextSegments(fields: string[]) {
        assert.deepEqual(fields, ["fontName", "fontWeight", "fills", "textStyleId"]);
        return [
          { start: 0, end: 6, characters: "Total ", fontName: { family: "Inter", style: "Regular" }, fontWeight: 400, fills: [solid("#9ca3af")], textStyleId: "S:body" },
          { start: 6, end: 8, characters: "12", fontName: { family: "Inter", style: "Bold" }, fontWeight: 700, fills: [solid("#ffffff", { boundVariables: { color: alias("VariableID:layer1") } })], textStyleId: "S:label-sm" }
        ];
      }
    }));
    const out: any = await serializeTree(text, 0, createContext("full"));
    assert.equal(out.text.fontName, "mixed");
    assert.equal(out.text.textStyle, "mixed");
    assert.equal(out.text.segments.length, 2);
    assert.deepEqual(out.text.segments[0], { start: 0, end: 6, characters: "Total ", fontName: { family: "Inter", style: "Regular" }, fontWeight: 400, fills: ["#9ca3af"], textStyle: "Body/body-md" });
    assert.deepEqual(out.text.segments[1].vars, { fills: ["Layer/layer1"] });
    assert.equal(out.text.segments[1].textStyle, "Label/label-sm");
  });
});

describe("AUTO line height in pixels", () => {
  const autoText = (props: Fake) => node("TEXT", "1:1", "T", textProps({ fontName: { family: "Elza", style: "Medium" }, fontSize: 16, ...props }));
  const measure = async (props: Fake) => ((await serializeTree(autoText(props), 0, createContext("compact"))) as any).text.lineHeightPx;

  it("measures a width-and-height box from its explicit lines", async () => {
    assert.equal(await measure({ characters: "Cart Total", height: 19, textAutoResize: "WIDTH_AND_HEIGHT" }), 19);
    assert.equal(await measure({ characters: "a\nb\nc\nd", height: 76, textAutoResize: "WIDTH_AND_HEIGHT" }), 19);
  });

  it("measures a height-auto box when exactly one line count fits", async () => {
    assert.equal(await measure({ characters: "Cart Total", height: 19, textAutoResize: "HEIGHT" }), 19);
    assert.equal(await measure({ characters: "long wrapped paragraph", height: 57, textAutoResize: "HEIGHT" }), 19);
  });

  it("writes nothing when the value is ambiguous or not measurable", async () => {
    // 150px at 20px: 5 × 30 and 6 × 25 both fit.
    assert.equal(await measure({ characters: "x", fontSize: 20, height: 150, textAutoResize: "HEIGHT" }), undefined);
    assert.equal(await measure({ characters: "x", height: 40, textAutoResize: "NONE" }), undefined);
    assert.equal(await measure({ characters: "x", height: 19.2, textAutoResize: "WIDTH_AND_HEIGHT" }), undefined);
    assert.equal(await measure({ characters: "x", height: 19, textAutoResize: "WIDTH_AND_HEIGHT", leadingTrim: "CAP_HEIGHT" }), undefined);
    assert.equal(await measure({ characters: "x", height: 19, textAutoResize: "WIDTH_AND_HEIGHT", lineHeight: { unit: "PIXELS", value: 24 } }), undefined);
  });
});

describe("paints, masks, corners, effects", () => {
  it("marks hidden paints and keeps visible SOLID paints as hex strings", () => {
    const paints = serializePaints([solid("#ff0000"), solid("#00ff00", { visible: false }), solid("#0000ff", { opacity: 0.5, blendMode: "MULTIPLY" })]);
    assert.deepEqual(paints, ["#ff0000", { color: "#00ff00", visible: false }, { color: "#0000ff80", blendMode: "MULTIPLY" }]);
  });

  it("serializes gradients and images", () => {
    const [gradient, image] = serializePaints([
      {
        type: "GRADIENT_LINEAR",
        visible: true,
        opacity: 1,
        blendMode: "NORMAL",
        gradientTransform: [[1, 0, 0], [0, 1, 0]],
        gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 0.5 } }]
      },
      { type: "IMAGE", visible: true, opacity: 0.8, blendMode: "NORMAL", imageHash: "abc", scaleMode: "FILL", scalingFactor: 0.5, rotation: 0 }
    ], "full") as any[];
    assert.deepEqual(gradient.stops, [{ color: "#ff0000", position: 0 }, { color: "#0000ff80", position: 1 }]);
    assert.deepEqual(gradient.handles, [[0, 0.5], [1, 0.5], [0, 1]]);
    assert.deepEqual(gradient.gradientTransform, [[1, 0, 0], [0, 1, 0]]);
    assert.deepEqual(image, { type: "IMAGE", opacity: 0.8, imageHash: "abc", scaleMode: "FILL" });
  });

  it("inverts a rotated gradient transform into REST-style handles", () => {
    // 90° top-to-bottom gradient as Figma stores it.
    const handles = gradientHandles([[0, 1, 0], [-1, 0, 1]]);
    assert.deepEqual(handles, [[0.5, 0], [0.5, 1], [0, 0]]);
  });

  it("flags masks and writes per-corner radii when mixed", async () => {
    const mask = node("RECTANGLE", "2188:1112", "Bounding box", frameProps({ isMask: true, maskType: "ALPHA", fills: [solid("#d9d9d9")] }));
    const rounded = node("RECTANGLE", "1:2", "Tab", frameProps({ cornerRadius: MIXED, topLeftRadius: 8, topRightRadius: 8, bottomRightRadius: 0, bottomLeftRadius: 0, cornerSmoothing: 0.6, blendMode: "MULTIPLY" }));
    const maskOut: any = await serializeTree(mask, 0, createContext("full"));
    assert.equal(maskOut.isMask, true);
    assert.equal(maskOut.maskType, undefined);
    const roundedOut: any = await serializeTree(rounded, 0, createContext("full"));
    assert.deepEqual(roundedOut.styles.radii, [8, 8, 0, 0]);
    assert.equal(roundedOut.styles.cornerSmoothing, 0.6);
    assert.equal(roundedOut.styles.blendMode, "MULTIPLY");
  });

  it("converts effect colors to hex and marks hidden effects", async () => {
    const frame = node("FRAME", "1:1", "Card", frameProps({
      effects: [
        { type: "DROP_SHADOW", visible: true, color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 4 }, radius: 8, spread: 0, blendMode: "NORMAL", showShadowBehindNode: false },
        { type: "LAYER_BLUR", visible: false, radius: 4, blurType: "NORMAL" }
      ]
    }));
    const out: any = await serializeTree(frame, 0, createContext("full"));
    assert.deepEqual(out.styles.effects, [
      { type: "DROP_SHADOW", color: "#00000040", offset: { x: 0, y: 4 }, radius: 8 },
      { type: "LAYER_BLUR", visible: false, radius: 4 }
    ]);
  });
});

describe("output hygiene", () => {
  it("omits default values: locked false, empty pluginData, empty paints, unit opacity", async () => {
    const plain = node("FRAME", "1:1", "Plain", frameProps());
    const out: any = await serializeTree(plain, 0, createContext("full"));
    assert.deepEqual(Object.keys(out).sort(), ["bounds", "id", "name", "styles", "type", "visible"]);
  });

  it("keeps pluginData values when present", async () => {
    const screen = node("FRAME", "1:1", "Screen", frameProps({ getPluginData: (key: string) => (key === "screenKey" ? "home" : "") }));
    const out: any = await serializeTree(screen, 0, createContext("compact"));
    assert.deepEqual(out.pluginData, { screenKey: "home" });
  });

  it("drops only the field whose getter throws", async () => {
    const frame = node("FRAME", "1:1", "Weird", frameProps({ fills: [solid("#123456")] }));
    Object.defineProperty(frame, "effects", { get() { throw new Error("boom"); } });
    Object.defineProperty(frame, "layoutSizingHorizontal", { get() { throw new Error("boom"); } });
    const out: any = await serializeTree(frame, 0, createContext("full"));
    assert.deepEqual(out.styles.fills, ["#123456"]);
    assert.equal(out.styles.effects, undefined);
  });

  it("minimal detail has no styles, vars or text block", async () => {
    const { label } = cartSummary();
    const out: any = await serializeNode(label, 0, "minimal");
    assert.equal(out.styles, undefined);
    assert.equal(out.vars, undefined);
    assert.equal(out.text, undefined);
    assert.equal(out.characters, "Cart Total");
  });

  it("puts refs only on the root of a tree", async () => {
    const { summary } = cartSummary();
    const out: any = await serializeTree(summary, 3, createContext("full"));
    assert.ok(out.refs.variables["Border/border-primary"]);
    assert.ok(out.refs.styles["Label/label-sm"]);
    assert.equal(out.children[0].refs, undefined);
  });
});

describe("nothing is left out silently", () => {
  const styles = async (props: Fake, parent?: Fake) => {
    const target = node("FRAME", "1:1", "F", frameProps(props));
    if (parent) link(parent, [target]);
    return (await serializeTree(target, 0, createContext("compact")) as any).styles;
  };

  it("says the gap is automatic when Figma ignores the stored number", async () => {
    const layout = { layoutMode: "HORIZONTAL", itemSpacing: 24 };
    assert.equal((await styles({ ...layout, primaryAxisAlignItems: "SPACE_BETWEEN" })).autoLayout.itemSpacing, "auto");
    assert.equal((await styles({ ...layout, primaryAxisAlignItems: "MIN" })).autoLayout.itemSpacing, 24);
  });

  it("reports grid layouts and the place of a child in them", async () => {
    const grid = { layoutMode: "GRID", gridRowCount: 1, gridColumnCount: 2, gridRowGap: 0, gridColumnGap: 8, gridRowSizes: [{ type: "HUG" }], gridColumnSizes: [{ type: "FLEX", value: 1 }, { type: "FIXED", value: 80 }] };
    const { autoLayout } = await styles(grid);
    assert.deepEqual([autoLayout.gridColumnCount, autoLayout.gridRowGap, autoLayout.gridColumnGap, autoLayout.gridColumnSizes[1]], [2, 0, 8, { type: "FIXED", value: 80 }]);
    assert.deepEqual(autoLayout.gridRowSizes, [{ type: "HUG" }]);
    const child = await styles({ gridRowAnchorIndex: 0, gridColumnAnchorIndex: 1, gridRowSpan: 1, gridColumnSpan: 1 }, node("FRAME", "0:5", "Grid", frameProps(grid)));
    assert.deepEqual([child.layout.gridColumnAnchorIndex, child.layout.gridColumnSpan], [1, 1]);
  });

  it("reports constraints where they apply", async () => {
    const constraints = { horizontal: "STRETCH", vertical: "MIN" };
    assert.deepEqual((await styles({ constraints })).layout.constraints, constraints);
    assert.equal((await styles({ constraints: { horizontal: "MIN", vertical: "MIN" } })).layout, undefined);
    const row = () => node("FRAME", "0:5", "Row", frameProps({ layoutMode: "HORIZONTAL" }));
    assert.equal((await styles({ constraints }, row())).layout?.constraints, undefined, "auto layout ignores them");
    assert.deepEqual((await styles({ constraints, layoutPositioning: "ABSOLUTE" }, row())).layout.constraints, constraints);
  });

  it("reports scrolling, layout grids, mixed fills, image filters and crops", async () => {
    const layoutGrids = [{ pattern: "GRID", sectionSize: 8 }];
    const imageTransform = [[1, 0, 0], [0, 1, 0]];
    const out = await styles({ overflowDirection: "VERTICAL", layoutGrids, fills: [{ type: "IMAGE", imageHash: "h", scaleMode: "CROP", imageTransform, filters: { exposure: 0.5, contrast: 0 } }] });
    assert.deepEqual([out.overflowDirection, out.layoutGrids, out.fills[0].filters, out.fills[0].imageTransform], ["VERTICAL", layoutGrids, { exposure: 0.5 }, imageTransform]);
    assert.equal((await styles({ fills: MIXED })).fills, "mixed");
    assert.equal((await styles({ overflowDirection: "NONE", layoutGrids: [] })).overflowDirection, undefined);
  });

  it("names the variables of gradient stops", async () => {
    const gradient = { type: "GRADIENT_LINEAR", gradientStops: [{ position: 0, color: { ...rgb("#ffffff"), a: 1 }, boundVariables: { color: alias("VariableID:border-primary") } }, { position: 1, color: { ...rgb("#000000"), a: 1 } }] };
    const out: any = await serializeTree(node("FRAME", "1:1", "F", frameProps({ fills: [solid("#123456"), gradient] })), 0, createContext("compact"));
    assert.deepEqual(out.vars.fills, [null, ["Border/border-primary", null]]);
  });

  it("reports lists, links and missing fonts", async () => {
    const plain = node("TEXT", "1:1", "T", textProps({ characters: "a", hasMissingFont: true, hyperlink: { type: "URL", value: "https://example.com" }, getRangeListOptions: () => ({ type: "UNORDERED" }) }));
    const { text }: any = await serializeTree(plain, 0, createContext("compact"));
    assert.deepEqual([text.missingFont, text.hyperlink.value, text.list], [true, "https://example.com", "UNORDERED"]);
    const segments = [
      { start: 0, end: 1, characters: "a", hyperlink: null, listOptions: { type: "ORDERED" } },
      { start: 1, end: 2, characters: "b", hyperlink: { type: "NODE", value: "1:9" }, listOptions: { type: "NONE" } }
    ];
    let asked: string[] = [];
    const mixed = node("TEXT", "1:2", "T", textProps({ characters: "ab", hyperlink: MIXED, getRangeListOptions: () => MIXED, getStyledTextSegments: (fields: string[]) => { asked = fields; return segments; } }));
    const parts: any = (await serializeTree(mixed, 0, createContext("compact")) as any).text;
    assert.deepEqual(asked, ["hyperlink", "listOptions"]);
    assert.deepEqual([parts.list, parts.hyperlink], ["mixed", "mixed"]);
    assert.deepEqual(parts.segments.map((part: any) => [part.list, part.hyperlink?.value]), [["ORDERED", undefined], [undefined, "1:9"]]);
  });

  it("says when an instance's component cannot be read", async () => {
    const lost = node("INSTANCE", "1:1", "I", frameProps({ getMainComponentAsync: async () => { throw new Error("gone"); } }));
    assert.deepEqual((await serializeTree(lost, 0, createContext("compact")) as any).component, { unresolved: true });
  });

  it("marks a root whose parent is hidden", async () => {
    const child = node("FRAME", "1:2", "C", frameProps());
    link(node("FRAME", "1:1", "P", frameProps({ visible: false })), [child]);
    const out: any = await serializeTree(child, 0, createContext("minimal"));
    assert.deepEqual([out.visible, out.hidden, /left out of every node/.test(out.omitted)], [true, true, true]);
  });
});
