// Read-side serialization of Figma nodes.
//
// This module never touches the `figma` global at import time, so tests can load it
// with a mock `figma` object (see plugin/test). Every property read goes through
// `safe()`: a getter that throws (e.g. componentPropertyDefinitions on a variant) only
// drops that field, never the whole request.
//
// Output rules: default values are not written (0, opacity 1, NORMAL/PASS_THROUGH,
// empty arrays, false, ...). Unknown values are never invented.

declare const figma: any;

export type DetailLevel = "minimal" | "compact" | "full";
type AnyNode = Record<string, any>;

type VariableInfo = {
  id: string;
  name: string;
  display: string;
  collection?: string;
  type?: string;
  key?: string;
  remote?: boolean;
};

type StyleInfo = {
  id: string;
  name: string;
  display: string;
  type?: string;
  key?: string;
  remote?: boolean;
};

/** Per-request caches. One context is shared by every node serialized in one command. */
export type SerializeContext = {
  detail: DetailLevel;
  variables: Map<string, Promise<VariableInfo | null>>;
  collections: Map<string, Promise<any>>;
  variableObjects: Map<string, Promise<any>>;
  styles: Map<string, Promise<StyleInfo | null>>;
  nodes: Map<string, Promise<any>>;
  mainComponents: Map<string, Promise<any>>;
  variableDisplayNames: Map<string, string>;
  styleDisplayNames: Map<string, string>;
};

/** Variables and styles referenced inside one serialized root (for its `refs` table). */
type Usage = {
  variables: Set<string>;
  styles: Set<string>;
};

export function createContext(detail: DetailLevel = "compact"): SerializeContext {
  return {
    detail,
    variables: new Map(),
    collections: new Map(),
    variableObjects: new Map(),
    styles: new Map(),
    nodes: new Map(),
    mainComponents: new Map(),
    variableDisplayNames: new Map(),
    styleDisplayNames: new Map()
  };
}

/**
 * Serialize a node subtree. With `withRefs`, the root object gets a `refs` table holding
 * details (collection, type, remote, key) of the variables and styles named in `vars`,
 * `textStyle`, `fillStyle`, ... anywhere in the subtree.
 */
export async function serializeTree(node: any, depth: number, ctx: SerializeContext, withRefs = true): Promise<Record<string, unknown>> {
  const usage: Usage = { variables: new Set(), styles: new Set() };
  const out = await serializeNodeInner(node, depth, ctx, usage);
  // visible is the node's own setting; a hidden parent outside this tree would go unnoticed.
  if (isHidden(node)) out.hidden = true;
  if (withRefs && ctx.detail === "minimal") {
    out.omitted = MINIMAL_OMITS;
  } else if (withRefs) {
    const refs = await buildRefs(usage, ctx);
    if (refs) out.refs = refs;
  }
  return out;
}

/** Said in every minimal answer: without it, a node with a fill or a component looks like one without. */
const MINIMAL_OMITS = "detail is minimal: styles, layout, text formatting, component info and variables are left out of every node";

/** Backward-compatible entry point used by write commands for their return values. */
export async function serializeNode(node: any, depth: number, detail: DetailLevel): Promise<unknown> {
  return serializeTree(node, depth, createContext(detail), false);
}

async function serializeNodeInner(node: any, depth: number, ctx: SerializeContext, usage: Usage): Promise<Record<string, unknown>> {
  const n = node as AnyNode;
  const out: Record<string, unknown> = { id: n.id, name: n.name, type: n.type };
  const bounds = getBounds(n);
  if (bounds) out.bounds = bounds;
  if ("visible" in n) out.visible = n.visible;
  if (safe(() => n.locked) === true) out.locked = true;
  if (safe(() => n.isMask) === true) {
    out.isMask = true;
    const maskType = safe(() => n.maskType);
    if (typeof maskType === "string" && maskType !== "ALPHA") out.maskType = maskType;
  }

  if (ctx.detail !== "minimal") {
    const pluginData = readPluginData(n);
    if (pluginData) out.pluginData = pluginData;
    out.styles = await serializeStyles(n, ctx, usage);
    await addComponentInfo(n, out, ctx);
    const vars = await collectVars(n, ctx, usage);
    if (vars) out.vars = vars;
  }

  if (n.type === "TEXT") {
    out.characters = n.characters;
    if (ctx.detail !== "minimal") out.text = await serializeText(n, ctx, usage);
  }

  if (depth > 0 && Array.isArray(safe(() => n.children))) {
    out.children = await Promise.all(n.children.map((child: any) => serializeNodeInner(child, depth - 1, ctx, usage)));
  } else if (depth <= 0) {
    // Cut off by depth: without this, a node with children looks the same as an empty one.
    const childCount = safe(() => n.children?.length);
    if (typeof childCount === "number" && childCount > 0) out.childCount = childCount;
  }
  return out;
}

function readPluginData(n: AnyNode) {
  if (typeof n.getPluginData !== "function") return undefined;
  const data: Record<string, string> = {};
  for (const key of ["screenKey", "route", "screenType"]) {
    const value = safe(() => n.getPluginData(key));
    if (value) data[key] = value;
  }
  return Object.keys(data).length > 0 ? data : undefined;
}

// ---------------------------------------------------------------------------
// Visual styles and layout

async function serializeStyles(n: AnyNode, ctx: SerializeContext, usage: Usage) {
  const styles: Record<string, unknown> = {};

  const fills = safe(() => n.fills);
  if (isMixed(fills)) styles.fills = "mixed";
  else if (Array.isArray(fills) && fills.length > 0) styles.fills = serializePaints(fills, ctx.detail);
  const strokes = safe(() => n.strokes);
  if (Array.isArray(strokes) && strokes.length > 0) {
    styles.strokes = serializePaints(strokes, ctx.detail);
    const stroke = serializeStrokeGeometry(n);
    if (stroke) styles.stroke = stroke;
  }

  const opacity = safe(() => n.opacity);
  if (typeof opacity === "number" && opacity !== 1) styles.opacity = round(opacity);
  const blendMode = safe(() => n.blendMode);
  if (typeof blendMode === "string" && blendMode !== "PASS_THROUGH" && blendMode !== "NORMAL") styles.blendMode = blendMode;
  const rotation = safe(() => n.rotation);
  if (typeof rotation === "number" && round(rotation) !== 0) styles.rotation = round(rotation);

  if ("cornerRadius" in n || "topLeftRadius" in n) {
    const radius = safe(() => n.cornerRadius);
    if (isMixed(radius)) {
      styles.radii = ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"].map((key) => numberOr(safe(() => n[key]), 0));
    } else if (typeof radius === "number" && (radius !== 0 || hasRadiusBinding(n))) {
      styles.cornerRadius = radius;
    }
    const smoothing = safe(() => n.cornerSmoothing);
    if (typeof smoothing === "number" && smoothing !== 0) styles.cornerSmoothing = round(smoothing);
  }

  const effects = safe(() => n.effects);
  if (Array.isArray(effects) && effects.length > 0) styles.effects = effects.map(serializeEffect);

  for (const [field, outKey] of [["fillStyleId", "fillStyle"], ["strokeStyleId", "strokeStyle"], ["effectStyleId", "effectStyle"], ["gridStyleId", "gridStyle"]] as const) {
    const styleRef = await resolveStyleField(n, field, ctx, usage);
    if (styleRef) styles[outKey] = styleRef;
  }

  if (safe(() => n.clipsContent) === true) styles.clipsContent = true;
  const overflow = safe(() => n.overflowDirection);
  if (typeof overflow === "string" && overflow !== "NONE") styles.overflowDirection = overflow;
  const layoutGrids = safe(() => n.layoutGrids);
  if (Array.isArray(layoutGrids) && layoutGrids.length > 0) styles.layoutGrids = layoutGrids;

  const autoLayout = serializeAutoLayout(n);
  if (autoLayout) styles.autoLayout = autoLayout;
  const layout = serializeLayoutChild(n);
  if (layout) styles.layout = layout;

  return styles;
}

function serializeStrokeGeometry(n: AnyNode) {
  const stroke: Record<string, unknown> = {};
  const weight = safe(() => n.strokeWeight);
  if (isMixed(weight)) {
    stroke.weights = ["strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"].map((key) => numberOr(safe(() => n[key]), 0));
  } else if (typeof weight === "number") {
    stroke.weight = weight;
  }
  const align = safe(() => n.strokeAlign);
  if (typeof align === "string") stroke.align = align;
  const dash = safe(() => n.dashPattern);
  if (Array.isArray(dash) && dash.length > 0) stroke.dash = [...dash];
  const cap = safe(() => n.strokeCap);
  if (typeof cap === "string" && cap !== "NONE") stroke.cap = cap;
  const join = safe(() => n.strokeJoin);
  if (typeof join === "string" && join !== "MITER") stroke.join = join;
  return Object.keys(stroke).length > 0 ? stroke : undefined;
}

function hasAutoLayout(n: AnyNode | null | undefined) {
  if (!n) return false;
  const mode = safe(() => n.layoutMode);
  return typeof mode === "string" && mode !== "NONE";
}

function serializeAutoLayout(n: AnyNode) {
  if (!hasAutoLayout(n)) return undefined;
  // The first eight fields are the pre-existing format and are always written together.
  const block: Record<string, unknown> = {
    layoutMode: n.layoutMode,
    paddingTop: safe(() => n.paddingTop),
    paddingRight: safe(() => n.paddingRight),
    paddingBottom: safe(() => n.paddingBottom),
    paddingLeft: safe(() => n.paddingLeft),
    // Figma keeps the last number while the gap is set to Auto, but does not use it.
    itemSpacing: safe(() => n.primaryAxisAlignItems) === "SPACE_BETWEEN" ? "auto" : safe(() => n.itemSpacing),
    primaryAxisAlignItems: safe(() => n.primaryAxisAlignItems),
    counterAxisAlignItems: safe(() => n.counterAxisAlignItems)
  };
  const wrap = safe(() => n.layoutWrap);
  if (wrap === "WRAP") {
    block.layoutWrap = wrap;
    const counterSpacing = safe(() => n.counterAxisSpacing);
    if (typeof counterSpacing === "number" && counterSpacing !== 0) block.counterAxisSpacing = counterSpacing;
    const alignContent = safe(() => n.counterAxisAlignContent);
    if (typeof alignContent === "string" && alignContent !== "AUTO") block.counterAxisAlignContent = alignContent;
  }
  if (n.layoutMode === "GRID") {
    for (const key of ["gridRowCount", "gridColumnCount", "gridRowGap", "gridColumnGap"]) {
      const value = safe(() => n[key]);
      if (typeof value === "number") block[key] = value;
    }
    for (const key of ["gridRowSizes", "gridColumnSizes"]) {
      const sizes = safe(() => n[key].map((track: any) => (track.value === undefined ? { type: track.type } : { type: track.type, value: track.value })));
      if (Array.isArray(sizes)) block[key] = sizes;
    }
  }
  if (safe(() => n.itemReverseZIndex) === true) block.itemReverseZIndex = true;
  if (safe(() => n.strokesIncludedInLayout) === true) block.strokesIncludedInLayout = true;
  return block;
}

function serializeLayoutChild(n: AnyNode) {
  const layout: Record<string, unknown> = {};
  const parent = safe(() => n.parent);
  const inAutoLayout = hasAutoLayout(parent);
  if (inAutoLayout || hasAutoLayout(n)) {
    const horizontal = safe(() => n.layoutSizingHorizontal);
    const vertical = safe(() => n.layoutSizingVertical);
    if (typeof horizontal === "string") layout.horizontal = horizontal;
    if (typeof vertical === "string") layout.vertical = vertical;
  }
  if (inAutoLayout) {
    const grow = safe(() => n.layoutGrow);
    if (typeof grow === "number" && grow !== 0) layout.grow = grow;
    if (safe(() => n.layoutAlign) === "STRETCH") layout.align = "STRETCH";
    if (safe(() => n.layoutPositioning) === "ABSOLUTE") layout.positioning = "ABSOLUTE";
  }
  if (inAutoLayout && safe(() => parent.layoutMode) === "GRID") {
    for (const key of ["gridRowAnchorIndex", "gridColumnAnchorIndex", "gridRowSpan", "gridColumnSpan"]) {
      const value = safe(() => n[key]);
      if (typeof value === "number") layout[key] = value;
    }
  }
  if (!inAutoLayout || layout.positioning === "ABSOLUTE") {
    const constraints = safe(() => n.constraints);
    if (constraints && (constraints.horizontal !== "MIN" || constraints.vertical !== "MIN")) {
      layout.constraints = { horizontal: constraints.horizontal, vertical: constraints.vertical };
    }
  }
  for (const key of ["minWidth", "maxWidth", "minHeight", "maxHeight"]) {
    const value = safe(() => n[key]);
    if (typeof value === "number") layout[key] = value;
  }
  return Object.keys(layout).length > 0 ? layout : undefined;
}

function hasRadiusBinding(n: AnyNode) {
  const bound = safe(() => n.boundVariables);
  if (!bound) return false;
  return ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius", "cornerRadius"].some((key) => bound[key]);
}

// ---------------------------------------------------------------------------
// Paints and effects

/**
 * SOLID paints stay hex strings (`#rrggbb`, alpha appended when opacity < 1) as before.
 * A hidden or non-NORMAL-blended SOLID becomes `{ color, visible?: false, blendMode? }`.
 * Other paint types become objects with their details.
 */
export function serializePaints(paints: readonly any[], detail: DetailLevel = "compact") {
  return paints.map((paint) => serializePaint(paint, detail));
}

function serializePaint(paint: any, detail: DetailLevel): unknown {
  const hidden = paint.visible === false;
  const blendMode = typeof paint.blendMode === "string" && paint.blendMode !== "NORMAL" ? paint.blendMode : undefined;
  if (paint.type === "SOLID") {
    const color = colorHex(paint.color, paint.opacity ?? 1);
    if (!hidden && !blendMode) return color;
    const out: Record<string, unknown> = { color };
    if (hidden) out.visible = false;
    if (blendMode) out.blendMode = blendMode;
    return out;
  }

  const out: Record<string, unknown> = { type: paint.type };
  if (hidden) out.visible = false;
  if (typeof paint.opacity === "number" && paint.opacity !== 1) out.opacity = round(paint.opacity);
  if (blendMode) out.blendMode = blendMode;

  if (typeof paint.type === "string" && paint.type.startsWith("GRADIENT_")) {
    out.stops = (paint.gradientStops || []).map((stop: any) => ({
      color: colorHex(stop.color, stop.color?.a ?? 1),
      position: round(stop.position)
    }));
    if (Array.isArray(paint.gradientTransform)) {
      const handles = gradientHandles(paint.gradientTransform);
      if (handles) out.handles = handles;
      if (detail === "full") out.gradientTransform = paint.gradientTransform.map((row: number[]) => row.map((value) => round(value, 4)));
    }
  } else if (paint.type === "IMAGE" || paint.type === "VIDEO") {
    if (paint.imageHash) out.imageHash = paint.imageHash;
    if (paint.videoHash) out.videoHash = paint.videoHash;
    if (paint.scaleMode) out.scaleMode = paint.scaleMode;
    if (paint.scaleMode === "TILE" && typeof paint.scalingFactor === "number" && paint.scalingFactor !== 1) out.scalingFactor = round(paint.scalingFactor);
    if (typeof paint.rotation === "number" && paint.rotation !== 0) out.rotation = paint.rotation;
    if (paint.filters) {
      const filters = Object.fromEntries(Object.entries(paint.filters).filter(([, value]) => typeof value === "number" && value !== 0));
      if (Object.keys(filters).length > 0) out.filters = filters;
    }
    if (paint.scaleMode === "CROP" && Array.isArray(paint.imageTransform)) out.imageTransform = paint.imageTransform;
  }
  return out;
}

/**
 * Gradient handle positions in the node's normalized (0..1) space, in the same convention as
 * the Figma REST API's `gradientHandlePositions`: [start, end, width-handle]. Derived by
 * inverting `gradientTransform`.
 */
export function gradientHandles(transform: number[][]) {
  const [[a, b, c], [d, e, f]] = transform;
  const det = a * e - b * d;
  if (!det) return undefined;
  const invert = (x: number, y: number) => {
    const px = x - c;
    const py = y - f;
    return [round((e * px - b * py) / det, 4), round((-d * px + a * py) / det, 4)];
  };
  return [invert(0, 0.5), invert(1, 0.5), invert(0, 1)];
}

function serializeEffect(effect: any) {
  const out: Record<string, unknown> = { type: effect.type };
  if (effect.visible === false) out.visible = false;
  if (effect.color) out.color = colorHex(effect.color, effect.color.a ?? 1);
  if (effect.offset && (effect.offset.x || effect.offset.y)) out.offset = { x: round(effect.offset.x), y: round(effect.offset.y) };
  if (typeof effect.radius === "number" && effect.radius !== 0) out.radius = round(effect.radius);
  if (typeof effect.spread === "number" && effect.spread !== 0) out.spread = round(effect.spread);
  if (typeof effect.blendMode === "string" && effect.blendMode !== "NORMAL") out.blendMode = effect.blendMode;
  if (effect.showShadowBehindNode === true) out.showShadowBehindNode = true;
  if (typeof effect.blurType === "string" && effect.blurType !== "NORMAL") {
    out.blurType = effect.blurType;
    for (const key of ["startRadius", "startOffset", "endOffset"]) if (effect[key] != null) out[key] = effect[key];
  }
  // Newer effect types (NOISE, TEXTURE, GLASS ...) — keep their scalar fields as-is.
  for (const [key, value] of Object.entries(effect)) {
    if (key in out || key === "boundVariables" || ["visible", "color", "offset", "radius", "spread", "blendMode", "showShadowBehindNode", "blurType"].includes(key)) continue;
    if (value == null || value === false || value === 0) continue;
    if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") out[key] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Text

const TEXT_SEGMENT_FIELDS = ["fontName", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textCase", "textDecoration", "fills", "textStyleId", "fillStyleId", "hyperlink", "listOptions"];

async function serializeText(t: AnyNode, ctx: SerializeContext, usage: Usage) {
  const text: Record<string, unknown> = {};
  const mixed: string[] = [];

  for (const field of ["fontName", "fontSize", "fontWeight", "lineHeight", "letterSpacing"]) {
    const value = safe(() => t[field]);
    if (value === undefined) continue;
    if (isMixed(value)) {
      mixed.push(field);
      text[field] = "mixed";
    } else {
      text[field] = value;
    }
  }
  const alignH = safe(() => t.textAlignHorizontal);
  if (alignH !== undefined) text.textAlignHorizontal = isMixed(alignH) ? "mixed" : alignH;
  const alignV = safe(() => t.textAlignVertical);
  if (typeof alignV === "string" && alignV !== "TOP") text.textAlignVertical = alignV;

  for (const [field, defaultValue] of [["textCase", "ORIGINAL"], ["textDecoration", "NONE"]] as const) {
    const value = safe(() => t[field]);
    if (isMixed(value)) {
      mixed.push(field);
      text[field] = "mixed";
    } else if (typeof value === "string" && value !== defaultValue) {
      text[field] = value;
    }
  }

  const autoResize = safe(() => t.textAutoResize);
  if (typeof autoResize === "string") text.textAutoResize = autoResize;
  for (const field of ["paragraphSpacing", "paragraphIndent"]) {
    const value = safe(() => t[field]);
    if (typeof value === "number" && value !== 0) text[field] = value;
  }
  if (safe(() => t.textTruncation) === "ENDING") text.textTruncation = "ENDING";
  const maxLines = safe(() => t.maxLines);
  if (typeof maxLines === "number") text.maxLines = maxLines;
  const leadingTrim = safe(() => t.leadingTrim);
  if (typeof leadingTrim === "string" && leadingTrim !== "NONE") text.leadingTrim = leadingTrim;

  if (safe(() => t.hasMissingFont) === true) text.missingFont = true;
  const hyperlink = safe(() => t.hyperlink);
  if (isMixed(hyperlink)) {
    mixed.push("hyperlink");
    text.hyperlink = "mixed";
  } else if (hyperlink) {
    text.hyperlink = hyperlink;
  }
  // Bullets and numbers are not part of characters.
  const list = safe(() => t.getRangeListOptions(0, t.characters.length));
  if (isMixed(list)) {
    mixed.push("listOptions");
    text.list = "mixed";
  } else if (list?.type && list.type !== "NONE") {
    text.list = list.type;
  }

  const autoLineHeight = measureAutoLineHeight(t, text);
  if (autoLineHeight !== undefined) text.lineHeightPx = autoLineHeight;

  const textStyleId = safe(() => t.textStyleId);
  if (isMixed(textStyleId)) {
    mixed.push("textStyleId");
    text.textStyle = "mixed";
  } else if (typeof textStyleId === "string" && textStyleId) {
    text.textStyle = await resolveStyle(textStyleId, ctx, usage);
  }
  if (isMixed(safe(() => t.fills))) mixed.push("fills");
  if (isMixed(safe(() => t.fillStyleId))) mixed.push("fillStyleId");

  if (mixed.length > 0 && typeof t.getStyledTextSegments === "function") {
    const fields = TEXT_SEGMENT_FIELDS.filter((field) => mixed.includes(field));
    const segments = safe(() => t.getStyledTextSegments(fields));
    if (Array.isArray(segments)) {
      text.segments = await Promise.all(segments.map((segment: any) => serializeTextSegment(segment, fields, ctx, usage)));
    }
  }
  return text;
}

/**
 * Pixel line height for `lineHeight: AUTO`, which the Plugin API does not expose.
 *
 * Figma lays out AUTO lines at a whole-pixel height per line (Elza 16px → 19, not the
 * font-metric 19.2 the REST API reports), so an auto-sized box is exactly lines × that value.
 * Measured only when unambiguous:
 * - WIDTH_AND_HEIGHT: no wrapping, so the line count is the number of explicit line breaks.
 * - HEIGHT: wrapping is possible; accepted only if exactly one line count gives a whole-pixel
 *   height within 1.0–1.5 × fontSize.
 * Fixed or truncated boxes, mixed sizes, leading trim and paragraph spacing are skipped.
 */
function measureAutoLineHeight(t: AnyNode, text: Record<string, unknown>) {
  const lineHeight = text.lineHeight as { unit?: string } | undefined;
  const fontSize = text.fontSize;
  if (lineHeight?.unit !== "AUTO" || typeof fontSize !== "number" || fontSize <= 0) return undefined;
  // Mixed fonts on one line can change the line box; leading trim / paragraph spacing change the total.
  if (text.fontName === "mixed" || text.leadingTrim !== undefined || text.paragraphSpacing !== undefined) return undefined;
  const height = safe(() => t.height);
  const characters = safe(() => t.characters);
  if (typeof height !== "number" || height <= 0 || typeof characters !== "string") return undefined;
  const explicitLines = characters.split(/\n|\u2028/).length;
  const plausible = (perLine: number) =>
    perLine >= fontSize && perLine <= fontSize * 1.5 && Math.abs(perLine - Math.round(perLine)) <= 0.01;

  if (text.textAutoResize === "WIDTH_AND_HEIGHT") {
    const perLine = height / explicitLines;
    return plausible(perLine) ? Math.round(perLine) : undefined;
  }
  if (text.textAutoResize !== "HEIGHT") return undefined;

  const candidates: number[] = [];
  for (let lines = explicitLines; lines <= Math.floor(height / fontSize); lines += 1) {
    if (plausible(height / lines)) candidates.push(Math.round(height / lines));
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

async function serializeTextSegment(segment: any, fields: string[], ctx: SerializeContext, usage: Usage) {
  const out: Record<string, unknown> = { start: segment.start, end: segment.end, characters: segment.characters };
  for (const field of fields) {
    const value = segment[field];
    if (value === undefined) continue;
    if (field === "fills") {
      out.fills = serializePaints(value, ctx.detail);
      const fillVars = await paintVars(value, ctx, usage);
      if (fillVars) out.vars = { fills: fillVars };
    } else if (field === "textStyleId") {
      if (value) out.textStyle = await resolveStyle(value, ctx, usage);
    } else if (field === "fillStyleId") {
      if (value) out.fillStyle = await resolveStyle(value, ctx, usage);
    } else if (field === "listOptions") {
      if (value.type !== "NONE") out.list = value.type;
    } else if (field === "hyperlink") {
      if (value) out.hyperlink = value;
    } else {
      out[field] = value;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Components

async function addComponentInfo(n: AnyNode, out: Record<string, unknown>, ctx: SerializeContext) {
  const parent = safe(() => n.parent);
  const isVariant = n.type === "COMPONENT" && parent?.type === "COMPONENT_SET";

  if (n.type === "INSTANCE") {
    const main = await getMainComponent(n, ctx);
    out.component = main ? describeMainComponent(main) : { unresolved: true };
    const props = safe(() => n.componentProperties);
    if (props && typeof props === "object" && Object.keys(props).length > 0) {
      const serialized: Record<string, unknown> = {};
      for (const [name, prop] of Object.entries<any>(props)) {
        const entry: Record<string, unknown> = { type: prop.type, value: prop.value };
        if (prop.type === "INSTANCE_SWAP" && typeof prop.value === "string") {
          const swapName = await nodeName(prop.value, ctx);
          if (swapName) entry.name = swapName;
        }
        serialized[name] = entry;
      }
      out.componentProperties = serialized;
    }
  }

  if (n.type === "COMPONENT" || n.type === "COMPONENT_SET") {
    const key = safe(() => n.key);
    if (key) out.key = key;
    if (safe(() => n.remote) === true) out.remote = true;
    const description = safe(() => n.description);
    if (description) out.description = description;
  }

  if (n.type === "COMPONENT_SET" || (n.type === "COMPONENT" && !isVariant)) {
    const definitions = safe(() => n.componentPropertyDefinitions);
    if (definitions && typeof definitions === "object" && Object.keys(definitions).length > 0) {
      out.componentPropertyDefinitions = await serializePropertyDefinitions(definitions, ctx);
    }
  }
  if (isVariant) {
    const variantProperties = safe(() => n.variantProperties);
    if (variantProperties && typeof variantProperties === "object") out.variantProperties = variantProperties;
  }

  const references = safe(() => n.componentPropertyReferences);
  if (references && typeof references === "object" && Object.keys(references).length > 0) {
    out.componentPropertyReferences = { ...references };
  }
}

function describeMainComponent(main: AnyNode) {
  const component: Record<string, unknown> = { id: main.id, name: main.name };
  const key = safe(() => main.key);
  if (key) component.key = key;
  if (safe(() => main.remote) === true) component.remote = true;
  const parent = safe(() => main.parent);
  if (parent?.type === "COMPONENT_SET") {
    const set: Record<string, unknown> = { id: parent.id, name: parent.name };
    const setKey = safe(() => parent.key);
    if (setKey) set.key = setKey;
    component.set = set;
  }
  return component;
}

export async function serializePropertyDefinitions(definitions: Record<string, any>, ctx?: SerializeContext) {
  const out: Record<string, unknown> = {};
  for (const [name, definition] of Object.entries<any>(definitions)) {
    const entry: Record<string, unknown> = { type: definition.type, defaultValue: definition.defaultValue };
    if (definition.type === "INSTANCE_SWAP" && ctx && typeof definition.defaultValue === "string") {
      const defaultName = await nodeName(definition.defaultValue, ctx);
      if (defaultName) entry.defaultName = defaultName;
    }
    if (Array.isArray(definition.variantOptions) && definition.variantOptions.length > 0) entry.variantOptions = [...definition.variantOptions];
    if (Array.isArray(definition.preferredValues) && definition.preferredValues.length > 0) entry.preferredValues = definition.preferredValues;
    out[name] = entry;
  }
  return out;
}

function getMainComponent(n: AnyNode, ctx: SerializeContext) {
  let pending = ctx.mainComponents.get(n.id);
  if (!pending) {
    pending = (async () => {
      try {
        if (typeof n.getMainComponentAsync === "function") return await n.getMainComponentAsync();
        return n.mainComponent ?? null;
      } catch {
        return null;
      }
    })();
    ctx.mainComponents.set(n.id, pending);
  }
  return pending;
}

async function nodeName(id: string, ctx: SerializeContext) {
  let pending = ctx.nodes.get(id);
  if (!pending) {
    pending = (async () => {
      try {
        return await figma.getNodeByIdAsync(id);
      } catch {
        return null;
      }
    })();
    ctx.nodes.set(id, pending);
  }
  const node = await pending;
  if (!node) return undefined;
  const parent = safe(() => node.parent);
  return parent?.type === "COMPONENT_SET" ? `${parent.name} / ${node.name}` : node.name;
}

// ---------------------------------------------------------------------------
// Variables

function isAlias(value: any): value is { id: string; type?: string } {
  return !!value && typeof value === "object" && typeof value.id === "string" && (value.type === "VARIABLE_ALIAS" || value.type === undefined);
}

/** Variable name per paint; for a gradient, a list with the name per stop. null where nothing is bound. */
async function paintVars(paints: readonly any[], ctx: SerializeContext, usage: Usage) {
  const colorVar = (item: any): Promise<string | null> => {
    const alias = item?.boundVariables?.color;
    return isAlias(alias) ? resolveVariable(alias.id, ctx, usage) : Promise.resolve(null);
  };
  const names = await Promise.all(paints.map(async (paint) => {
    if (!Array.isArray(paint?.gradientStops)) return colorVar(paint);
    const stops = await Promise.all(paint.gradientStops.map(colorVar));
    return stops.some((name) => name != null) ? stops : null;
  }));
  return names.some((name) => name != null) ? names : undefined;
}

async function collectVars(n: AnyNode, ctx: SerializeContext, usage: Usage) {
  const vars: Record<string, unknown> = {};

  for (const field of ["fills", "strokes"]) {
    const paints = safe(() => n[field]);
    if (!Array.isArray(paints)) continue;
    const names = await paintVars(paints, ctx, usage);
    if (names) vars[field] = names;
  }

  const effects = safe(() => n.effects);
  if (Array.isArray(effects)) {
    const effectVars = await Promise.all(effects.map(async (effect: any) => {
      const bound = effect?.boundVariables;
      if (!bound || typeof bound !== "object") return null;
      const record: Record<string, string> = {};
      for (const [key, alias] of Object.entries<any>(bound)) if (isAlias(alias)) record[key] = await resolveVariable(alias.id, ctx, usage);
      return Object.keys(record).length > 0 ? record : null;
    }));
    if (effectVars.some((entry) => entry != null)) vars.effects = effectVars;
  }

  const bound = safe(() => n.boundVariables);
  if (bound && typeof bound === "object") {
    for (const [field, value] of Object.entries<any>(bound)) {
      // Paint/effect bindings are reported per paint above; text range fills via text segments.
      if (field === "fills" || field === "strokes" || field === "effects" || field === "textRangeFills") continue;
      if (isAlias(value)) {
        vars[field] = await resolveVariable(value.id, ctx, usage);
      } else if (Array.isArray(value)) {
        const names = await Promise.all(value.map((alias: any) => (isAlias(alias) ? resolveVariable(alias.id, ctx, usage) : Promise.resolve(null))));
        if (names.length === 0) continue;
        vars[field] = names.every((name) => name === names[0]) ? names[0] : names;
      } else if (value && typeof value === "object") {
        const record: Record<string, string> = {};
        for (const [key, alias] of Object.entries<any>(value)) if (isAlias(alias)) record[key] = await resolveVariable(alias.id, ctx, usage);
        if (Object.keys(record).length > 0) vars[field] = record;
      }
    }
  }

  collapseSame(vars, ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"], "cornerRadius");
  collapseSame(vars, ["strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"], "strokeWeight");
  return Object.keys(vars).length > 0 ? vars : undefined;
}

function collapseSame(vars: Record<string, unknown>, keys: string[], into: string) {
  if (!keys.every((key) => typeof vars[key] === "string")) return;
  const first = vars[keys[0]];
  if (!keys.every((key) => vars[key] === first)) return;
  for (const key of keys) delete vars[key];
  if (vars[into] === undefined) vars[into] = first;
}

function lookupVariable(id: string, ctx: SerializeContext) {
  let pending = ctx.variables.get(id);
  if (!pending) {
    pending = (async (): Promise<VariableInfo | null> => {
      try {
        const api = figma.variables;
        if (!api || typeof api.getVariableByIdAsync !== "function") return null;
        const variable = await api.getVariableByIdAsync(id);
        if (!variable) return null;
        let collection: string | undefined;
        const collectionNode = await lookupCollection(variable.variableCollectionId, ctx);
        if (collectionNode?.name) collection = collectionNode.name;
        const info: VariableInfo = { id, name: variable.name, display: variable.name, collection, type: variable.resolvedType };
        if (variable.key) info.key = variable.key;
        if (variable.remote === true) info.remote = true;
        // A bare number as a name (e.g. Spacing "8" = 32px) reads like a value in `vars`; qualify it.
        const baseName = collection && /^-?[\d.]+$/.test(variable.name) ? `${collection}/${variable.name}` : variable.name;
        info.display = uniqueDisplay(ctx.variableDisplayNames, id, baseName, collection);
        return info;
      } catch {
        return null;
      }
    })();
    ctx.variables.set(id, pending);
  }
  return pending;
}

function lookupCollection(id: string | undefined, ctx: SerializeContext) {
  if (!id) return Promise.resolve(null);
  let pending = ctx.collections.get(id);
  if (!pending) {
    pending = (async () => {
      try {
        const api = figma.variables;
        if (!api || typeof api.getVariableCollectionByIdAsync !== "function") return null;
        return await api.getVariableCollectionByIdAsync(id);
      } catch {
        return null;
      }
    })();
    ctx.collections.set(id, pending);
  }
  return pending;
}

/** Returns the variable's display name (its name, disambiguated on collision) or the raw id. */
async function resolveVariable(id: string, ctx: SerializeContext, usage: Usage): Promise<string> {
  const info = await lookupVariable(id, ctx);
  if (!info) return id;
  usage.variables.add(id);
  return info.display;
}

function uniqueDisplay(registry: Map<string, string>, id: string, name: string, qualifier?: string) {
  const existing = registry.get(name);
  if (existing === undefined || existing === id) {
    registry.set(name, id);
    return name;
  }
  const qualified = `${name} (${qualifier || id})`;
  registry.set(qualified, id);
  return qualified;
}

/** Collect every variable id bound anywhere in a node (node fields, paints, effects, text ranges, gradient stops). */
export function collectBoundVariableIds(n: AnyNode, into: Set<string>) {
  const visit = (value: any, depth: number) => {
    if (!value || typeof value !== "object" || depth > 4) return;
    if (isAlias(value) && value.type === "VARIABLE_ALIAS") {
      into.add(value.id);
      return;
    }
    for (const child of Array.isArray(value) ? value : Object.values(value)) visit(child, depth + 1);
  };
  visit(safe(() => n.boundVariables), 0);
  for (const field of ["fills", "strokes", "effects"]) {
    const list = safe(() => n[field]);
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      visit(item?.boundVariables, 0);
      if (Array.isArray(item?.gradientStops)) for (const stop of item.gradientStops) visit(stop?.boundVariables, 0);
    }
  }
}

/** Names of the variables bound to a style (same shape as a node's vars). */
export async function describeStyleVars(style: AnyNode, ctx: SerializeContext) {
  const usage: Usage = { variables: new Set(), styles: new Set() };
  const vars = await collectVars({ boundVariables: safe(() => style.boundVariables), effects: safe(() => style.effects) }, ctx, usage);
  if (vars?.paints) return vars;
  const paints = safe(() => style.paints);
  const names = Array.isArray(paints) ? await paintVars(paints, ctx, usage) : undefined;
  return names ? { ...vars, paints: names } : vars;
}

const MAX_ALIAS_CHAIN = 10;

/**
 * The value a variable ends up with in each of its modes, by mode name: colors as hex, aliases
 * followed to the end as { value, alias: [names] }. As in Figma, an alias into a collection
 * without a mode of the same name uses that collection's default mode, reported as `mode`.
 */
export async function resolveVariableValues(variable: any, ctx: SerializeContext) {
  const own = await lookupCollection(variable.variableCollectionId, ctx);
  const out: Record<string, unknown> = {};
  for (const [modeId, raw] of Object.entries<any>(safe(() => variable.valuesByMode) || {})) {
    const modeName: string = own?.modes?.find((mode: any) => mode.modeId === modeId)?.name ?? modeId;
    const alias: string[] = [];
    let value = raw;
    let usedMode: string | undefined;
    let unresolved: string | undefined;
    while (value?.type === "VARIABLE_ALIAS") {
      const target = alias.length < MAX_ALIAS_CHAIN ? await lookupVariableObject(value.id, ctx) : null;
      const collection = target && await lookupCollection(target.variableCollectionId, ctx);
      if (!target || !collection) {
        unresolved = value.id;
        break;
      }
      alias.push(target.name);
      const mode = collection.modes.find((item: any) => item.name === modeName) ?? collection.modes.find((item: any) => item.modeId === collection.defaultModeId);
      usedMode = mode && mode.name !== modeName ? mode.name : undefined;
      value = mode && target.valuesByMode[mode.modeId];
    }
    const final = value && typeof value === "object" && typeof value.r === "number" ? colorHex(value, value.a ?? 1) : value;
    if (unresolved) out[modeName] = { unresolved, alias };
    else if (alias.length > 0) out[modeName] = { value: final, alias, ...(usedMode ? { mode: usedMode } : {}) };
    else out[modeName] = final;
  }
  return out;
}

function lookupVariableObject(id: string, ctx: SerializeContext) {
  let pending = ctx.variableObjects.get(id);
  if (!pending) {
    pending = (async () => {
      try {
        return await figma.variables.getVariableByIdAsync(id);
      } catch {
        return null;
      }
    })();
    ctx.variableObjects.set(id, pending);
  }
  return pending;
}

export async function describeVariable(id: string, ctx: SerializeContext) {
  return lookupVariable(id, ctx);
}

// ---------------------------------------------------------------------------
// Styles

async function resolveStyleField(n: AnyNode, field: string, ctx: SerializeContext, usage: Usage) {
  const id = safe(() => n[field]);
  if (isMixed(id)) return "mixed";
  if (typeof id !== "string" || !id) return undefined;
  return resolveStyle(id, ctx, usage);
}

async function resolveStyle(id: string, ctx: SerializeContext, usage: Usage): Promise<string> {
  let pending = ctx.styles.get(id);
  if (!pending) {
    pending = (async (): Promise<StyleInfo | null> => {
      try {
        const style = typeof figma.getStyleByIdAsync === "function" ? await figma.getStyleByIdAsync(id) : null;
        if (!style) return null;
        const info: StyleInfo = { id, name: style.name, display: style.name, type: style.type };
        if (style.key) info.key = style.key;
        if (style.remote === true) info.remote = true;
        info.display = uniqueDisplay(ctx.styleDisplayNames, id, style.name, style.type);
        return info;
      } catch {
        return null;
      }
    })();
    ctx.styles.set(id, pending);
  }
  const info = await pending;
  if (!info) return id;
  usage.styles.add(id);
  return info.display;
}

// ---------------------------------------------------------------------------
// refs table

async function buildRefs(usage: Usage, ctx: SerializeContext) {
  const full = ctx.detail === "full";
  const refs: Record<string, unknown> = {};
  if (usage.variables.size > 0) {
    const variables: Record<string, unknown> = {};
    for (const id of usage.variables) {
      const info = await ctx.variables.get(id);
      if (!info) continue;
      const entry: Record<string, unknown> = {};
      if (info.display !== info.name) entry.name = info.name;
      if (info.collection) entry.collection = info.collection;
      if (info.type) entry.type = info.type;
      if (info.remote) entry.remote = true;
      if (full) {
        entry.id = info.id;
        if (info.key) entry.key = info.key;
      }
      variables[info.display] = entry;
    }
    refs.variables = sortKeys(variables);
  }
  if (usage.styles.size > 0) {
    const styles: Record<string, unknown> = {};
    for (const id of usage.styles) {
      const info = await ctx.styles.get(id);
      if (!info) continue;
      const entry: Record<string, unknown> = {};
      if (info.type) entry.type = info.type;
      if (info.remote) entry.remote = true;
      if (full) {
        entry.id = info.id;
        if (info.key) entry.key = info.key;
      }
      styles[info.display] = entry;
    }
    refs.styles = sortKeys(styles);
  }
  return Object.keys(refs).length > 0 ? refs : undefined;
}

function sortKeys(record: Record<string, unknown>) {
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
}

// ---------------------------------------------------------------------------
// Local components (for figma_get_local_components / figma_search_design_system)

const MAX_VARIANTS_LISTED = 100;

export async function summarizeComponent(node: AnyNode) {
  const out: Record<string, unknown> = { id: node.id, key: safe(() => node.key), name: node.name, type: node.type };
  const page = pageName(node);
  if (page) out.page = page;
  const description = safe(() => node.description);
  if (description) out.description = description;
  const bounds = getBounds(node);
  if (bounds) out.bounds = bounds;
  const definitions = safe(() => node.componentPropertyDefinitions);
  if (definitions && typeof definitions === "object" && Object.keys(definitions).length > 0) {
    out.componentPropertyDefinitions = await serializePropertyDefinitions(definitions);
  }
  if (node.type === "COMPONENT_SET") {
    const variants = (safe(() => node.children) || []).filter((child: any) => child.type === "COMPONENT");
    out.variantCount = variants.length;
    if (variants.length > MAX_VARIANTS_LISTED) out.variantsTruncated = true;
    out.variants = variants.slice(0, MAX_VARIANTS_LISTED).map((variant: any) => {
      const entry: Record<string, unknown> = { id: variant.id, key: safe(() => variant.key), name: variant.name };
      const variantDescription = safe(() => variant.description);
      if (variantDescription) entry.description = variantDescription;
      return entry;
    });
  }
  return out;
}

function pageName(node: AnyNode) {
  let current = safe(() => node.parent);
  while (current) {
    if (current.type === "PAGE") return current.name as string;
    current = safe(() => current.parent);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Small helpers (also used by code.ts)

export function safe<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export function getBounds(node: any) {
  if (node && "x" in node && "y" in node && "width" in node && "height" in node) {
    return { x: round(node.x), y: round(node.y), width: round(node.width), height: round(node.height) };
  }
  return undefined;
}

/** Bounds in page coordinates, so nodes with different parents can be compared. */
export function getAbsoluteBounds(node: any) {
  const box = safe(() => node.absoluteBoundingBox);
  if (box) return { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) };
  const transform = safe(() => node.absoluteTransform);
  const bounds = getBounds(node);
  if (!bounds || !Array.isArray(transform)) return undefined;
  return { ...bounds, x: round(transform[0][2]), y: round(transform[1][2]) };
}

/** True when the node or any parent is hidden, i.e. it is not on the canvas whatever its own visible says. */
export function isHidden(node: any, cache: Map<string, boolean> = new Map()): boolean {
  if (!node || node.type === "PAGE" || node.type === "DOCUMENT") return false;
  const known = cache.get(node.id);
  if (known !== undefined) return known;
  const hidden = safe(() => node.visible) === false || isHidden(safe(() => node.parent), cache);
  cache.set(node.id, hidden);
  return hidden;
}

export function round(value: number, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function isMixed(value: unknown) {
  return typeof value === "symbol";
}

export function toHex(color: { r: number; g: number; b: number }) {
  return `#${[color.r, color.g, color.b].map((channel) => Math.round(channel * 255).toString(16).padStart(2, "0")).join("")}`;
}

function colorHex(color: { r: number; g: number; b: number }, alpha: number) {
  const hex = toHex(color);
  return alpha === 1 ? hex : `${hex}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
}

function numberOr(value: unknown, fallback: number) {
  return typeof value === "number" ? value : fallback;
}
