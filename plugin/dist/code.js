(() => {
  var __defProp = Object.defineProperty;
  var __defProps = Object.defineProperties;
  var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
  var __getOwnPropSymbols = Object.getOwnPropertySymbols;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __propIsEnum = Object.prototype.propertyIsEnumerable;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __spreadValues = (a, b) => {
    for (var prop in b || (b = {}))
      if (__hasOwnProp.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    if (__getOwnPropSymbols)
      for (var prop of __getOwnPropSymbols(b)) {
        if (__propIsEnum.call(b, prop))
          __defNormalProp(a, prop, b[prop]);
      }
    return a;
  };
  var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
  var __objRest = (source, exclude) => {
    var target = {};
    for (var prop in source)
      if (__hasOwnProp.call(source, prop) && exclude.indexOf(prop) < 0)
        target[prop] = source[prop];
    if (source != null && __getOwnPropSymbols)
      for (var prop of __getOwnPropSymbols(source)) {
        if (exclude.indexOf(prop) < 0 && __propIsEnum.call(source, prop))
          target[prop] = source[prop];
      }
    return target;
  };

  // plugin/src/serialize.ts
  function createContext(detail = "compact") {
    return {
      detail,
      variables: /* @__PURE__ */ new Map(),
      collections: /* @__PURE__ */ new Map(),
      variableObjects: /* @__PURE__ */ new Map(),
      styles: /* @__PURE__ */ new Map(),
      nodes: /* @__PURE__ */ new Map(),
      mainComponents: /* @__PURE__ */ new Map(),
      variableDisplayNames: /* @__PURE__ */ new Map(),
      styleDisplayNames: /* @__PURE__ */ new Map()
    };
  }
  async function serializeTree(node, depth, ctx, withRefs = true) {
    const usage = { variables: /* @__PURE__ */ new Set(), styles: /* @__PURE__ */ new Set() };
    const out = await serializeNodeInner(node, depth, ctx, usage);
    if (isHidden(node)) out.hidden = true;
    if (withRefs && ctx.detail === "minimal") {
      out.omitted = MINIMAL_OMITS;
    } else if (withRefs) {
      const refs = await buildRefs(usage, ctx);
      if (refs) out.refs = refs;
    }
    return out;
  }
  var MINIMAL_OMITS = "detail is minimal: styles, layout, text formatting, component info and variables are left out of every node";
  async function serializeNode(node, depth, detail) {
    return serializeTree(node, depth, createContext(detail), false);
  }
  async function serializeNodeInner(node, depth, ctx, usage) {
    const n = node;
    const out = { id: n.id, name: n.name, type: n.type };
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
      out.children = await Promise.all(n.children.map((child) => serializeNodeInner(child, depth - 1, ctx, usage)));
    } else if (depth <= 0) {
      const childCount = safe(() => {
        var _a;
        return (_a = n.children) == null ? void 0 : _a.length;
      });
      if (typeof childCount === "number" && childCount > 0) out.childCount = childCount;
    }
    return out;
  }
  function readPluginData(n) {
    if (typeof n.getPluginData !== "function") return void 0;
    const data = {};
    for (const key of ["screenKey", "route", "screenType"]) {
      const value = safe(() => n.getPluginData(key));
      if (value) data[key] = value;
    }
    return Object.keys(data).length > 0 ? data : void 0;
  }
  async function serializeStyles(n, ctx, usage) {
    const styles = {};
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
    for (const [field, outKey] of [["fillStyleId", "fillStyle"], ["strokeStyleId", "strokeStyle"], ["effectStyleId", "effectStyle"], ["gridStyleId", "gridStyle"]]) {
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
  function serializeStrokeGeometry(n) {
    const stroke = {};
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
    return Object.keys(stroke).length > 0 ? stroke : void 0;
  }
  function hasAutoLayout(n) {
    if (!n) return false;
    const mode = safe(() => n.layoutMode);
    return typeof mode === "string" && mode !== "NONE";
  }
  function serializeAutoLayout(n) {
    if (!hasAutoLayout(n)) return void 0;
    const block = {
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
        const sizes = safe(() => n[key].map((track) => track.value === void 0 ? { type: track.type } : { type: track.type, value: track.value }));
        if (Array.isArray(sizes)) block[key] = sizes;
      }
    }
    if (safe(() => n.itemReverseZIndex) === true) block.itemReverseZIndex = true;
    if (safe(() => n.strokesIncludedInLayout) === true) block.strokesIncludedInLayout = true;
    return block;
  }
  function serializeLayoutChild(n) {
    const layout = {};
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
    return Object.keys(layout).length > 0 ? layout : void 0;
  }
  function hasRadiusBinding(n) {
    const bound = safe(() => n.boundVariables);
    if (!bound) return false;
    return ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius", "cornerRadius"].some((key) => bound[key]);
  }
  function serializePaints(paints, detail = "compact") {
    return paints.map((paint) => serializePaint(paint, detail));
  }
  function serializePaint(paint, detail) {
    var _a;
    const hidden = paint.visible === false;
    const blendMode = typeof paint.blendMode === "string" && paint.blendMode !== "NORMAL" ? paint.blendMode : void 0;
    if (paint.type === "SOLID") {
      const color = colorHex(paint.color, (_a = paint.opacity) != null ? _a : 1);
      if (!hidden && !blendMode) return color;
      const out2 = { color };
      if (hidden) out2.visible = false;
      if (blendMode) out2.blendMode = blendMode;
      return out2;
    }
    const out = { type: paint.type };
    if (hidden) out.visible = false;
    if (typeof paint.opacity === "number" && paint.opacity !== 1) out.opacity = round(paint.opacity);
    if (blendMode) out.blendMode = blendMode;
    if (typeof paint.type === "string" && paint.type.startsWith("GRADIENT_")) {
      out.stops = (paint.gradientStops || []).map((stop) => {
        var _a2, _b;
        return {
          color: colorHex(stop.color, (_b = (_a2 = stop.color) == null ? void 0 : _a2.a) != null ? _b : 1),
          position: round(stop.position)
        };
      });
      if (Array.isArray(paint.gradientTransform)) {
        const handles = gradientHandles(paint.gradientTransform);
        if (handles) out.handles = handles;
        if (detail === "full") out.gradientTransform = paint.gradientTransform.map((row) => row.map((value) => round(value, 4)));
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
  function gradientHandles(transform) {
    const [[a, b, c], [d, e, f]] = transform;
    const det = a * e - b * d;
    if (!det) return void 0;
    const invert = (x, y) => {
      const px = x - c;
      const py = y - f;
      return [round((e * px - b * py) / det, 4), round((-d * px + a * py) / det, 4)];
    };
    return [invert(0, 0.5), invert(1, 0.5), invert(0, 1)];
  }
  function serializeEffect(effect) {
    var _a;
    const out = { type: effect.type };
    if (effect.visible === false) out.visible = false;
    if (effect.color) out.color = colorHex(effect.color, (_a = effect.color.a) != null ? _a : 1);
    if (effect.offset && (effect.offset.x || effect.offset.y)) out.offset = { x: round(effect.offset.x), y: round(effect.offset.y) };
    if (typeof effect.radius === "number" && effect.radius !== 0) out.radius = round(effect.radius);
    if (typeof effect.spread === "number" && effect.spread !== 0) out.spread = round(effect.spread);
    if (typeof effect.blendMode === "string" && effect.blendMode !== "NORMAL") out.blendMode = effect.blendMode;
    if (effect.showShadowBehindNode === true) out.showShadowBehindNode = true;
    if (typeof effect.blurType === "string" && effect.blurType !== "NORMAL") {
      out.blurType = effect.blurType;
      for (const key of ["startRadius", "startOffset", "endOffset"]) if (effect[key] != null) out[key] = effect[key];
    }
    for (const [key, value] of Object.entries(effect)) {
      if (key in out || key === "boundVariables" || ["visible", "color", "offset", "radius", "spread", "blendMode", "showShadowBehindNode", "blurType"].includes(key)) continue;
      if (value == null || value === false || value === 0) continue;
      if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") out[key] = value;
    }
    return out;
  }
  var TEXT_SEGMENT_FIELDS = ["fontName", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textCase", "textDecoration", "fills", "textStyleId", "fillStyleId", "hyperlink", "listOptions"];
  async function serializeText(t, ctx, usage) {
    const text = {};
    const mixed = [];
    for (const field of ["fontName", "fontSize", "fontWeight", "lineHeight", "letterSpacing"]) {
      const value = safe(() => t[field]);
      if (value === void 0) continue;
      if (isMixed(value)) {
        mixed.push(field);
        text[field] = "mixed";
      } else {
        text[field] = value;
      }
    }
    const alignH = safe(() => t.textAlignHorizontal);
    if (alignH !== void 0) text.textAlignHorizontal = isMixed(alignH) ? "mixed" : alignH;
    const alignV = safe(() => t.textAlignVertical);
    if (typeof alignV === "string" && alignV !== "TOP") text.textAlignVertical = alignV;
    for (const [field, defaultValue] of [["textCase", "ORIGINAL"], ["textDecoration", "NONE"]]) {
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
    const list = safe(() => t.getRangeListOptions(0, t.characters.length));
    if (isMixed(list)) {
      mixed.push("listOptions");
      text.list = "mixed";
    } else if ((list == null ? void 0 : list.type) && list.type !== "NONE") {
      text.list = list.type;
    }
    const autoLineHeight = measureAutoLineHeight(t, text);
    if (autoLineHeight !== void 0) text.lineHeightPx = autoLineHeight;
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
        text.segments = await Promise.all(segments.map((segment) => serializeTextSegment(segment, fields, ctx, usage)));
      }
    }
    return text;
  }
  function measureAutoLineHeight(t, text) {
    const lineHeight = text.lineHeight;
    const fontSize = text.fontSize;
    if ((lineHeight == null ? void 0 : lineHeight.unit) !== "AUTO" || typeof fontSize !== "number" || fontSize <= 0) return void 0;
    if (text.fontName === "mixed" || text.leadingTrim !== void 0 || text.paragraphSpacing !== void 0) return void 0;
    const height = safe(() => t.height);
    const characters = safe(() => t.characters);
    if (typeof height !== "number" || height <= 0 || typeof characters !== "string") return void 0;
    const explicitLines = characters.split(/\n|\u2028/).length;
    const plausible = (perLine) => perLine >= fontSize && perLine <= fontSize * 1.5 && Math.abs(perLine - Math.round(perLine)) <= 0.01;
    if (text.textAutoResize === "WIDTH_AND_HEIGHT") {
      const perLine = height / explicitLines;
      return plausible(perLine) ? Math.round(perLine) : void 0;
    }
    if (text.textAutoResize !== "HEIGHT") return void 0;
    const candidates = [];
    for (let lines = explicitLines; lines <= Math.floor(height / fontSize); lines += 1) {
      if (plausible(height / lines)) candidates.push(Math.round(height / lines));
    }
    return candidates.length === 1 ? candidates[0] : void 0;
  }
  async function serializeTextSegment(segment, fields, ctx, usage) {
    const out = { start: segment.start, end: segment.end, characters: segment.characters };
    for (const field of fields) {
      const value = segment[field];
      if (value === void 0) continue;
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
  async function addComponentInfo(n, out, ctx) {
    const parent = safe(() => n.parent);
    const isVariant = n.type === "COMPONENT" && (parent == null ? void 0 : parent.type) === "COMPONENT_SET";
    if (n.type === "INSTANCE") {
      const main = await getMainComponent(n, ctx);
      out.component = main ? describeMainComponent(main) : { unresolved: true };
      const props = safe(() => n.componentProperties);
      if (props && typeof props === "object" && Object.keys(props).length > 0) {
        const serialized = {};
        for (const [name, prop] of Object.entries(props)) {
          const entry = { type: prop.type, value: prop.value };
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
    if (n.type === "COMPONENT_SET" || n.type === "COMPONENT" && !isVariant) {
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
      out.componentPropertyReferences = __spreadValues({}, references);
    }
  }
  function describeMainComponent(main) {
    const component = { id: main.id, name: main.name };
    const key = safe(() => main.key);
    if (key) component.key = key;
    if (safe(() => main.remote) === true) component.remote = true;
    const parent = safe(() => main.parent);
    if ((parent == null ? void 0 : parent.type) === "COMPONENT_SET") {
      const set = { id: parent.id, name: parent.name };
      const setKey = safe(() => parent.key);
      if (setKey) set.key = setKey;
      component.set = set;
    }
    return component;
  }
  async function serializePropertyDefinitions(definitions, ctx) {
    const out = {};
    for (const [name, definition] of Object.entries(definitions)) {
      const entry = { type: definition.type, defaultValue: definition.defaultValue };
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
  function getMainComponent(n, ctx) {
    let pending = ctx.mainComponents.get(n.id);
    if (!pending) {
      pending = (async () => {
        var _a;
        try {
          if (typeof n.getMainComponentAsync === "function") return await n.getMainComponentAsync();
          return (_a = n.mainComponent) != null ? _a : null;
        } catch (e) {
          return null;
        }
      })();
      ctx.mainComponents.set(n.id, pending);
    }
    return pending;
  }
  async function nodeName(id, ctx) {
    let pending = ctx.nodes.get(id);
    if (!pending) {
      pending = (async () => {
        try {
          return await figma.getNodeByIdAsync(id);
        } catch (e) {
          return null;
        }
      })();
      ctx.nodes.set(id, pending);
    }
    const node = await pending;
    if (!node) return void 0;
    const parent = safe(() => node.parent);
    return (parent == null ? void 0 : parent.type) === "COMPONENT_SET" ? `${parent.name} / ${node.name}` : node.name;
  }
  function isAlias(value) {
    return !!value && typeof value === "object" && typeof value.id === "string" && (value.type === "VARIABLE_ALIAS" || value.type === void 0);
  }
  async function paintVars(paints, ctx, usage) {
    const colorVar = (item) => {
      var _a;
      const alias = (_a = item == null ? void 0 : item.boundVariables) == null ? void 0 : _a.color;
      return isAlias(alias) ? resolveVariable(alias.id, ctx, usage) : Promise.resolve(null);
    };
    const names = await Promise.all(paints.map(async (paint) => {
      if (!Array.isArray(paint == null ? void 0 : paint.gradientStops)) return colorVar(paint);
      const stops = await Promise.all(paint.gradientStops.map(colorVar));
      return stops.some((name) => name != null) ? stops : null;
    }));
    return names.some((name) => name != null) ? names : void 0;
  }
  async function collectVars(n, ctx, usage) {
    const vars = {};
    for (const field of ["fills", "strokes"]) {
      const paints = safe(() => n[field]);
      if (!Array.isArray(paints)) continue;
      const names = await paintVars(paints, ctx, usage);
      if (names) vars[field] = names;
    }
    const effects = safe(() => n.effects);
    if (Array.isArray(effects)) {
      const effectVars = await Promise.all(effects.map(async (effect) => {
        const bound2 = effect == null ? void 0 : effect.boundVariables;
        if (!bound2 || typeof bound2 !== "object") return null;
        const record = {};
        for (const [key, alias] of Object.entries(bound2)) if (isAlias(alias)) record[key] = await resolveVariable(alias.id, ctx, usage);
        return Object.keys(record).length > 0 ? record : null;
      }));
      if (effectVars.some((entry) => entry != null)) vars.effects = effectVars;
    }
    const bound = safe(() => n.boundVariables);
    if (bound && typeof bound === "object") {
      for (const [field, value] of Object.entries(bound)) {
        if (field === "fills" || field === "strokes" || field === "effects" || field === "textRangeFills") continue;
        if (isAlias(value)) {
          vars[field] = await resolveVariable(value.id, ctx, usage);
        } else if (Array.isArray(value)) {
          const names = await Promise.all(value.map((alias) => isAlias(alias) ? resolveVariable(alias.id, ctx, usage) : Promise.resolve(null)));
          if (names.length === 0) continue;
          vars[field] = names.every((name) => name === names[0]) ? names[0] : names;
        } else if (value && typeof value === "object") {
          const record = {};
          for (const [key, alias] of Object.entries(value)) if (isAlias(alias)) record[key] = await resolveVariable(alias.id, ctx, usage);
          if (Object.keys(record).length > 0) vars[field] = record;
        }
      }
    }
    collapseSame(vars, ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"], "cornerRadius");
    collapseSame(vars, ["strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"], "strokeWeight");
    return Object.keys(vars).length > 0 ? vars : void 0;
  }
  function collapseSame(vars, keys, into) {
    if (!keys.every((key) => typeof vars[key] === "string")) return;
    const first = vars[keys[0]];
    if (!keys.every((key) => vars[key] === first)) return;
    for (const key of keys) delete vars[key];
    if (vars[into] === void 0) vars[into] = first;
  }
  function lookupVariable(id, ctx) {
    let pending = ctx.variables.get(id);
    if (!pending) {
      pending = (async () => {
        try {
          const api = figma.variables;
          if (!api || typeof api.getVariableByIdAsync !== "function") return null;
          const variable = await api.getVariableByIdAsync(id);
          if (!variable) return null;
          let collection;
          const collectionNode = await lookupCollection(variable.variableCollectionId, ctx);
          if (collectionNode == null ? void 0 : collectionNode.name) collection = collectionNode.name;
          const info = { id, name: variable.name, display: variable.name, collection, type: variable.resolvedType };
          if (variable.key) info.key = variable.key;
          if (variable.remote === true) info.remote = true;
          const baseName = collection && /^-?[\d.]+$/.test(variable.name) ? `${collection}/${variable.name}` : variable.name;
          info.display = uniqueDisplay(ctx.variableDisplayNames, id, baseName, collection);
          return info;
        } catch (e) {
          return null;
        }
      })();
      ctx.variables.set(id, pending);
    }
    return pending;
  }
  function lookupCollection(id, ctx) {
    if (!id) return Promise.resolve(null);
    let pending = ctx.collections.get(id);
    if (!pending) {
      pending = (async () => {
        try {
          const api = figma.variables;
          if (!api || typeof api.getVariableCollectionByIdAsync !== "function") return null;
          return await api.getVariableCollectionByIdAsync(id);
        } catch (e) {
          return null;
        }
      })();
      ctx.collections.set(id, pending);
    }
    return pending;
  }
  async function resolveVariable(id, ctx, usage) {
    const info = await lookupVariable(id, ctx);
    if (!info) return id;
    usage.variables.add(id);
    return info.display;
  }
  function uniqueDisplay(registry, id, name, qualifier) {
    const existing = registry.get(name);
    if (existing === void 0 || existing === id) {
      registry.set(name, id);
      return name;
    }
    const qualified = `${name} (${qualifier || id})`;
    registry.set(qualified, id);
    return qualified;
  }
  function collectBoundVariableIds(n, into) {
    const visit = (value, depth) => {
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
        visit(item == null ? void 0 : item.boundVariables, 0);
        if (Array.isArray(item == null ? void 0 : item.gradientStops)) for (const stop of item.gradientStops) visit(stop == null ? void 0 : stop.boundVariables, 0);
      }
    }
  }
  async function describeStyleVars(style, ctx) {
    const usage = { variables: /* @__PURE__ */ new Set(), styles: /* @__PURE__ */ new Set() };
    const vars = await collectVars({ boundVariables: safe(() => style.boundVariables), effects: safe(() => style.effects) }, ctx, usage);
    if (vars == null ? void 0 : vars.paints) return vars;
    const paints = safe(() => style.paints);
    const names = Array.isArray(paints) ? await paintVars(paints, ctx, usage) : void 0;
    return names ? __spreadProps(__spreadValues({}, vars), { paints: names }) : vars;
  }
  var MAX_ALIAS_CHAIN = 10;
  async function resolveVariableValues(variable, ctx) {
    var _a, _b, _c, _d, _e;
    const own = await lookupCollection(variable.variableCollectionId, ctx);
    const out = {};
    for (const [modeId, raw] of Object.entries(safe(() => variable.valuesByMode) || {})) {
      const modeName = (_c = (_b = (_a = own == null ? void 0 : own.modes) == null ? void 0 : _a.find((mode) => mode.modeId === modeId)) == null ? void 0 : _b.name) != null ? _c : modeId;
      const alias = [];
      let value = raw;
      let usedMode;
      let unresolved;
      while ((value == null ? void 0 : value.type) === "VARIABLE_ALIAS") {
        const target = alias.length < MAX_ALIAS_CHAIN ? await lookupVariableObject(value.id, ctx) : null;
        const collection = target && await lookupCollection(target.variableCollectionId, ctx);
        if (!target || !collection) {
          unresolved = value.id;
          break;
        }
        alias.push(target.name);
        const mode = (_d = collection.modes.find((item) => item.name === modeName)) != null ? _d : collection.modes.find((item) => item.modeId === collection.defaultModeId);
        usedMode = mode && mode.name !== modeName ? mode.name : void 0;
        value = mode && target.valuesByMode[mode.modeId];
      }
      const final = value && typeof value === "object" && typeof value.r === "number" ? colorHex(value, (_e = value.a) != null ? _e : 1) : value;
      if (unresolved) out[modeName] = { unresolved, alias };
      else if (alias.length > 0) out[modeName] = __spreadValues({ value: final, alias }, usedMode ? { mode: usedMode } : {});
      else out[modeName] = final;
    }
    return out;
  }
  function lookupVariableObject(id, ctx) {
    let pending = ctx.variableObjects.get(id);
    if (!pending) {
      pending = (async () => {
        try {
          return await figma.variables.getVariableByIdAsync(id);
        } catch (e) {
          return null;
        }
      })();
      ctx.variableObjects.set(id, pending);
    }
    return pending;
  }
  async function describeVariable(id, ctx) {
    return lookupVariable(id, ctx);
  }
  async function resolveStyleField(n, field, ctx, usage) {
    const id = safe(() => n[field]);
    if (isMixed(id)) return "mixed";
    if (typeof id !== "string" || !id) return void 0;
    return resolveStyle(id, ctx, usage);
  }
  async function resolveStyle(id, ctx, usage) {
    let pending = ctx.styles.get(id);
    if (!pending) {
      pending = (async () => {
        try {
          const style = typeof figma.getStyleByIdAsync === "function" ? await figma.getStyleByIdAsync(id) : null;
          if (!style) return null;
          const info2 = { id, name: style.name, display: style.name, type: style.type };
          if (style.key) info2.key = style.key;
          if (style.remote === true) info2.remote = true;
          info2.display = uniqueDisplay(ctx.styleDisplayNames, id, style.name, style.type);
          return info2;
        } catch (e) {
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
  async function buildRefs(usage, ctx) {
    const full = ctx.detail === "full";
    const refs = {};
    if (usage.variables.size > 0) {
      const variables = {};
      for (const id of usage.variables) {
        const info = await ctx.variables.get(id);
        if (!info) continue;
        const entry = {};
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
      const styles = {};
      for (const id of usage.styles) {
        const info = await ctx.styles.get(id);
        if (!info) continue;
        const entry = {};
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
    return Object.keys(refs).length > 0 ? refs : void 0;
  }
  function sortKeys(record) {
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
  }
  var MAX_VARIANTS_LISTED = 100;
  async function summarizeComponent(node) {
    const out = { id: node.id, key: safe(() => node.key), name: node.name, type: node.type };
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
      const variants = (safe(() => node.children) || []).filter((child) => child.type === "COMPONENT");
      out.variantCount = variants.length;
      if (variants.length > MAX_VARIANTS_LISTED) out.variantsTruncated = true;
      out.variants = variants.slice(0, MAX_VARIANTS_LISTED).map((variant) => {
        const entry = { id: variant.id, key: safe(() => variant.key), name: variant.name };
        const variantDescription = safe(() => variant.description);
        if (variantDescription) entry.description = variantDescription;
        return entry;
      });
    }
    return out;
  }
  function pageName(node) {
    let current = safe(() => node.parent);
    while (current) {
      if (current.type === "PAGE") return current.name;
      current = safe(() => current.parent);
    }
    return void 0;
  }
  function safe(read) {
    try {
      return read();
    } catch (e) {
      return void 0;
    }
  }
  function getBounds(node) {
    if (node && "x" in node && "y" in node && "width" in node && "height" in node) {
      return { x: round(node.x), y: round(node.y), width: round(node.width), height: round(node.height) };
    }
    return void 0;
  }
  function getAbsoluteBounds(node) {
    const box = safe(() => node.absoluteBoundingBox);
    if (box) return { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) };
    const transform = safe(() => node.absoluteTransform);
    const bounds = getBounds(node);
    if (!bounds || !Array.isArray(transform)) return void 0;
    return __spreadProps(__spreadValues({}, bounds), { x: round(transform[0][2]), y: round(transform[1][2]) });
  }
  function isHidden(node, cache = /* @__PURE__ */ new Map()) {
    if (!node || node.type === "PAGE" || node.type === "DOCUMENT") return false;
    const known = cache.get(node.id);
    if (known !== void 0) return known;
    const hidden = safe(() => node.visible) === false || isHidden(safe(() => node.parent), cache);
    cache.set(node.id, hidden);
    return hidden;
  }
  function round(value, digits = 2) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
  }
  function isMixed(value) {
    return typeof value === "symbol";
  }
  function toHex(color) {
    return `#${[color.r, color.g, color.b].map((channel) => Math.round(channel * 255).toString(16).padStart(2, "0")).join("")}`;
  }
  function colorHex(color, alpha) {
    const hex = toHex(color);
    return alpha === 1 ? hex : `${hex}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
  }
  function numberOr(value, fallback) {
    return typeof value === "number" ? value : fallback;
  }

  // plugin/src/export.ts
  var WAVE_SIZE = 25;
  async function exportNodes(nodes, format, scale, encode) {
    const settings = {
      format,
      constraint: format === "SVG" || format === "PDF" ? void 0 : { type: "SCALE", value: scale }
    };
    const exportOne = async (node) => {
      const entry = { nodeId: node.id, nodeName: node.name, format };
      if (typeof node.width === "number") entry.width = Math.round(node.width * 100) / 100;
      if (typeof node.height === "number") entry.height = Math.round(node.height * 100) / 100;
      try {
        entry.base64 = encode(await node.exportAsync(settings));
      } catch (error) {
        entry.error = error instanceof Error ? error.message : String(error);
      }
      return entry;
    };
    const results = [];
    for (let index = 0; index < nodes.length; index += WAVE_SIZE) {
      results.push(...await Promise.all(nodes.slice(index, index + WAVE_SIZE).map(exportOne)));
    }
    return results;
  }

  // plugin/src/pages.ts
  var FIGMA_OFFLINE = "Unable to establish connection to Figma";
  var FIGMA_LOAD_TIMEOUT = /unable to establish connection to figma/i;
  function isFigmaLoadTimeout(error) {
    return FIGMA_LOAD_TIMEOUT.test(error instanceof Error ? error.message : String(error));
  }
  var activity = null;
  var lastLoadFailure = null;
  var loadedPages = /* @__PURE__ */ new Set();
  function setActivity(next) {
    activity = next ? __spreadValues(__spreadValues({}, activity), next) : null;
  }
  function getActivity() {
    return activity;
  }
  function getLastLoadFailure() {
    return lastLoadFailure;
  }
  function recordLoadFailure(failure) {
    lastLoadFailure = __spreadValues({ at: (/* @__PURE__ */ new Date()).toISOString() }, failure);
  }
  var windowHidden = false;
  var visibleAt = null;
  var disconnectedAt = null;
  function setWindowHidden(hidden, at = Date.now()) {
    if (!hidden || !windowHidden && visibleAt !== null) visibleAt = at;
    windowHidden = hidden;
    if (!hidden) disconnectedAt = null;
  }
  var RECONNECT_MS = 2e4;
  function staysDisconnected(now) {
    return windowHidden && (visibleAt === null || now - visibleAt >= RECONNECT_MS);
  }
  function isWindowHidden() {
    return windowHidden;
  }
  var DISCONNECTED_MS = 15e3;
  function markPageLoaded(pageId) {
    loadedPages.add(pageId);
  }
  var FigmaLoadTimeoutError = class extends Error {
    constructor(message, attempts, elapsedMs, original) {
      super(message);
      this.attempts = attempts;
      this.elapsedMs = elapsedMs;
      this.original = original;
      this.name = "FigmaLoadTimeoutError";
    }
    /** Figma has no connection to its servers (otherwise the load just took too long). */
    get offline() {
      return isFigmaLoadTimeout(this.original);
    }
  };
  var defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function withLoadRetry(fn, options = {}) {
    var _a, _b, _c, _d, _e, _f;
    const attempts = Math.max(1, (_a = options.attempts) != null ? _a : 5);
    const budgetMs = (_b = options.budgetMs) != null ? _b : 55e3;
    const delayMs = (_c = options.delayMs) != null ? _c : 250;
    const now = (_d = options.now) != null ? _d : Date.now;
    const sleep = (_e = options.sleep) != null ? _e : defaultSleep;
    const start = now();
    let attempt = 0;
    for (; ; ) {
      attempt += 1;
      const attemptStart = now();
      try {
        return await withinBudget(fn(), budgetMs - (now() - start));
      } catch (error) {
        if (error instanceof BudgetSpentError) throw new FigmaLoadTimeoutError(error.message, attempt, now() - start, error.message);
        if (!isFigmaLoadTimeout(error)) throw error;
        const elapsedMs = now() - start;
        const next = now() - attemptStart;
        if (staysDisconnected(attemptStart) || attempt >= attempts || elapsedMs >= budgetMs || elapsedMs + next > budgetMs) {
          throw new FigmaLoadTimeoutError(
            error instanceof Error ? error.message : String(error),
            attempt,
            elapsedMs,
            error instanceof Error ? error.message : String(error)
          );
        }
        (_f = options.onRetry) == null ? void 0 : _f.call(options, attempt, error);
        await sleep(delayMs);
      }
    }
  }
  var BudgetSpentError = class extends Error {
  };
  function withinBudget(work, ms) {
    let timer;
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new BudgetSpentError("Figma did not answer in time.")), Math.max(0, ms));
    });
    return Promise.race([work, expired]).finally(() => clearTimeout(timer));
  }
  function loadTimeoutMessage(target, attempts, elapsedMs, offline) {
    var _a;
    const page = target.pageId ? `page "${(_a = target.pageName) != null ? _a : "?"}" (${target.pageId})` : "the page that holds it";
    const what = target.nodeId ? `node ${target.nodeId}${target.pageId ? ` on ${page}` : ""}` : page;
    const tries = attempts === 0 ? "not tried again" : `${attempts === 1 ? "1 attempt" : `${attempts} attempts`}, ${Math.round(elapsedMs / 1e3)} s`;
    if (!offline) {
      return `Figma did not finish loading ${what} in time (${tries}). The page may be very large; Figma keeps loading in the background, so retry, or open the page in Figma first.${windowHidden ? " The Figma window is hidden, which can stop page loads: bring it to the front." : ""}`;
    }
    const cause = windowHidden ? "The Figma window is covered by other windows, minimized or showing another tab; Figma drops its connection then. Bring that window to the front, wait about 10 seconds and retry." : "Its window was hidden until recently or the internet connection is down. Keep the Figma window visible and retry in about 10 seconds.";
    const limits = target.nodeId ? " The node id may also not exist: Figma cannot check that without the connection." : "";
    return `Cannot read ${what}: Figma Desktop is not connected to Figma's servers (${tries}). ${cause} Pages that are already loaded can still be read.${limits}`;
  }
  async function ensurePageLoaded(page, options = {}) {
    var _a;
    const now = (_a = options.now) != null ? _a : Date.now;
    if (loadedPages.has(page.id) || typeof page.loadAsync !== "function") {
      return { id: page.id, name: page.name, alreadyLoaded: true, attempts: 0, elapsedMs: 0 };
    }
    if (windowHidden && disconnectedAt !== null && now() - disconnectedAt < DISCONNECTED_MS) {
      throw new FigmaLoadTimeoutError(loadTimeoutMessage({ pageId: page.id, pageName: page.name }, 0, 0, true), 0, 0, FIGMA_OFFLINE);
    }
    const start = now();
    let attempts = 1;
    setActivity({ stage: "loading page", command: options.command, pageId: page.id, pageName: page.name, attempt: 1 });
    try {
      await withLoadRetry(() => page.loadAsync.call(page), __spreadProps(__spreadValues({}, options), {
        onRetry: (attempt, error) => {
          var _a2;
          attempts = attempt + 1;
          setActivity({ stage: "loading page (retry)", pageId: page.id, pageName: page.name, attempt: attempts });
          (_a2 = options.onRetry) == null ? void 0 : _a2.call(options, attempt, error);
        }
      }));
    } catch (error) {
      if (error instanceof FigmaLoadTimeoutError) {
        recordLoadFailure({ command: options.command, pageId: page.id, pageName: page.name, attempts: error.attempts, elapsedMs: error.elapsedMs, error: error.original });
        if (staysDisconnected(now()) && error.offline) disconnectedAt = now();
        throw new FigmaLoadTimeoutError(loadTimeoutMessage({ pageId: page.id, pageName: page.name }, error.attempts, error.elapsedMs, error.offline), error.attempts, error.elapsedMs, error.original);
      }
      throw error;
    }
    loadedPages.add(page.id);
    disconnectedAt = null;
    return { id: page.id, name: page.name, alreadyLoaded: false, attempts, elapsedMs: now() - start };
  }
  function foldText(text) {
    return text.normalize("NFC").toLowerCase().replace(/i\u0307/g, "i").replace(/\u0131/g, "i");
  }
  function nameMatches(node, query) {
    var _a;
    return !query || foldText(String((_a = node.name) != null ? _a : "")).includes(query);
  }
  function findMatches(root, match) {
    var _a;
    const { types } = match;
    const query = match.query ? foldText(match.query) : void 0;
    const accepts = (node) => (!types || types.has(node.type)) && nameMatches(node, query);
    const found = [];
    if (root.type !== "PAGE" && root.type !== "DOCUMENT" && accepts(root)) found.push(root);
    let descendants = null;
    if (types && types.size > 0 && typeof root.findAllWithCriteria === "function") {
      try {
        descendants = root.findAllWithCriteria({ types: Array.from(types) }).filter((node) => nameMatches(node, query));
      } catch (e) {
        descendants = null;
      }
    }
    if (!descendants && typeof root.findAll === "function") descendants = root.findAll((node) => accepts(node));
    if (!descendants) {
      descendants = [];
      const stack = [...(_a = root.children) != null ? _a : []].reverse();
      while (stack.length > 0) {
        const node = stack.pop();
        if (accepts(node)) descendants.push(node);
        if (node.children) for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index]);
      }
    }
    return found.concat(descendants);
  }
  function visitOutcome(result) {
    return typeof result === "boolean" ? { done: result, more: false } : result;
  }
  async function searchPages(pages, visit, options = {}) {
    var _a, _b, _c, _d;
    const now = (_a = options.now) != null ? _a : Date.now;
    const budget = (_b = options.timeBudgetMs) != null ? _b : 4e4;
    const load = (_c = options.load) != null ? _c : ((page) => ensurePageLoaded(page, { command: options.command }));
    const start = now();
    const report = { scope: "document", searchedPages: [], skippedPages: [], truncated: false, elapsedMs: 0 };
    for (let index = 0; index < pages.length; index += 1) {
      const page = pages[index];
      if (now() - start >= budget) {
        report.truncated = true;
        report.reason = "timeBudget";
        for (const rest of pages.slice(index)) report.skippedPages.push({ id: rest.id, name: rest.name, reason: "time budget spent" });
        break;
      }
      const pageStart = now();
      try {
        await load(page);
      } catch (error) {
        report.truncated = true;
        report.reason = (_d = report.reason) != null ? _d : "pageLoad";
        report.skippedPages.push({ id: page.id, name: page.name, reason: error instanceof Error ? error.message : String(error) });
        continue;
      }
      setActivity({ stage: "searching page", command: options.command, pageId: page.id, pageName: page.name, attempt: void 0 });
      const { done, more } = visitOutcome(await visit(page));
      report.searchedPages.push({ id: page.id, name: page.name, ms: now() - pageStart });
      if (done) {
        const rest = pages.slice(index + 1);
        if (rest.length > 0 || more) {
          report.truncated = true;
          report.reason = "limit";
          for (const skipped of rest) report.skippedPages.push({ id: skipped.id, name: skipped.name, reason: "limit reached" });
        }
        break;
      }
    }
    report.elapsedMs = now() - start;
    return report;
  }

  // plugin/src/code.ts
  figma.showUI(__html__, { width: 280, height: 156 });
  figma.skipInvisibleInstanceChildren = false;
  figma.ui.onmessage = async (message) => {
    if (!message || !("id" in message)) {
      if ((message == null ? void 0 : message.type) === "ui-ready") postPluginStatus();
      if ((message == null ? void 0 : message.type) === "window-visibility") {
        setWindowHidden(message.hidden === true);
        postPluginStatus();
      }
      if ((message == null ? void 0 : message.type) === "resize-ui") {
        figma.ui.resize(Number(message.width || 280), Number(message.height || 156));
      }
      return;
    }
    const startedAt = Date.now();
    running.add(message.id);
    setActivity({ stage: "running", command: message.command, pageId: void 0, pageName: void 0, nodeId: void 0, attempt: void 0 });
    const heartbeat = setInterval(() => {
      figma.ui.postMessage({ type: "progress", requestId: message.id, command: message.command, elapsedMs: Date.now() - startedAt, activity: ownActivity(message.command) });
    }, PROGRESS_INTERVAL_MS);
    try {
      const result = await handleCommand(message);
      figma.ui.postMessage({ id: message.id, ok: true, result });
    } catch (error) {
      figma.ui.postMessage({
        id: message.id,
        ok: false,
        error: describeError(error, message.command, Date.now() - startedAt)
      });
    } finally {
      clearInterval(heartbeat);
      running.delete(message.id);
      if (running.size === 0) setActivity(null);
      postPluginStatus();
    }
  };
  var PROGRESS_INTERVAL_MS = 5e3;
  var running = /* @__PURE__ */ new Set();
  function ownActivity(command) {
    return running.size <= 1 ? getActivity() : { stage: "running", command };
  }
  function describeError(error, command, elapsedMs) {
    const text = error instanceof Error ? error.message : String(error);
    if (error instanceof FigmaLoadTimeoutError || !isFigmaLoadTimeout(error)) return text;
    const activity2 = ownActivity(command);
    const target = { pageId: activity2 == null ? void 0 : activity2.pageId, pageName: activity2 == null ? void 0 : activity2.pageName, nodeId: activity2 == null ? void 0 : activity2.nodeId };
    recordLoadFailure(__spreadProps(__spreadValues({ command }, target), { attempts: 1, elapsedMs, error: text }));
    return `${loadTimeoutMessage(target, 1, elapsedMs, true)} (while running ${command})`;
  }
  markPageLoaded(figma.currentPage.id);
  figma.on("currentpagechange", () => markPageLoaded(figma.currentPage.id));
  figma.on("selectionchange", postPluginStatus);
  figma.on("currentpagechange", postPluginStatus);
  postPluginStatus();
  async function handleCommand(message) {
    var _a;
    const params = message.params || {};
    if (PAGE_HINT_COMMANDS.has(message.command)) await preloadHintedPage(params, message.command);
    switch (message.command) {
      case "load_page":
        return loadPage(params);
      case "get_document":
        return getDocument(params);
      case "get_metadata":
        return getMetadata();
      case "get_pages":
        return getPages();
      case "get_selection": {
        const ctx = createContext("compact");
        return Promise.all(figma.currentPage.selection.map((node) => serializeTree(node, 1, ctx)));
      }
      case "get_node":
        return serializeTree(await requireNode(String(params.nodeId)), Number((_a = params.depth) != null ? _a : 2), createContext("full"));
      case "get_nodes_info":
        return getNodesInfo(params);
      case "get_design_context":
        return getDesignContext(params);
      case "search_nodes":
        return searchNodes(params);
      case "scan_text_nodes":
        return scanTextNodes(params);
      case "scan_nodes_by_types":
        return scanNodesByTypes(params);
      case "get_reactions":
        return getReactions(params);
      case "get_viewport":
        return getViewport();
      case "get_fonts":
        return getFonts(params);
      case "get_styles":
        return getStyles();
      case "get_variable_defs":
        return getVariableDefs(params);
      case "get_local_components":
        return getLocalComponents();
      case "get_annotations":
        return getAnnotations(params);
      case "export_tokens":
        return exportTokens();
      case "get_libraries":
        return getLibraries(params);
      case "search_design_system":
        return searchDesignSystem(params);
      case "create_frame":
        return createFrame(params);
      case "create_rectangle":
        return createRectangle(params);
      case "create_ellipse":
        return createEllipse(params);
      case "create_text":
        return createText(params);
      case "import_image":
        return importImage(params);
      case "create_component":
        return createComponent(params);
      case "create_section":
        return createSection(params);
      case "create_screen_frames":
        return createScreenFrames(params);
      case "set_text":
        return setText(String(params.nodeId), String(params.text));
      case "set_fills":
        return setFills(params);
      case "set_strokes":
        return setStrokes(params);
      case "move_nodes":
        return moveNodes(params);
      case "resize_nodes":
        return resizeNodes(params);
      case "rename_node":
        return renameNode(params);
      case "clone_node":
        return cloneNode(params);
      case "set_opacity":
        return setOpacity(params);
      case "set_corner_radius":
        return setCornerRadius(params);
      case "set_auto_layout":
        return setAutoLayout(params);
      case "delete_nodes":
        return deleteNodes(params);
      case "set_visible":
        return setVisible(params);
      case "lock_nodes":
        return setLocked(params, true);
      case "unlock_nodes":
        return setLocked(params, false);
      case "rotate_nodes":
        return rotateNodes(params);
      case "reorder_nodes":
        return reorderNodes(params);
      case "set_blend_mode":
        return setBlendMode(params);
      case "set_constraints":
        return setConstraints(params);
      case "measure_spacing":
        return measureSpacing(params);
      case "align_distribute":
        return alignDistribute(params);
      case "set_layout_grid":
        return setLayoutGrid(params);
      case "reparent_nodes":
        return reparentNodes(params);
      case "batch_rename_nodes":
        return batchRenameNodes(params);
      case "find_replace_text":
        return findReplaceText(params);
      case "set_effects":
        return setEffects(params);
      case "create_paint_style":
        return createPaintStyle(params);
      case "create_text_style":
        return createTextStyle(params);
      case "create_effect_style":
        return createEffectStyle(params);
      case "create_grid_style":
        return createGridStyle(params);
      case "update_paint_style":
        return updatePaintStyle(params);
      case "delete_style":
        return deleteStyle(params);
      case "apply_style_to_node":
        return applyStyleToNode(params);
      case "bind_variable_to_node":
        return bindVariableToNode(params);
      case "create_variable_collection":
        return createVariableCollection(params);
      case "add_variable_mode":
        return addVariableMode(params);
      case "create_variable":
        return createVariable(params);
      case "set_variable_value":
        return setVariableValue(params);
      case "delete_variable":
        return deleteVariable(params);
      case "navigate_to_page":
        return navigateToPage(params);
      case "add_page":
        return addPage(params);
      case "delete_page":
        return deletePage(params);
      case "rename_page":
        return renamePage(params);
      case "group_nodes":
        return groupNodes(params);
      case "ungroup_nodes":
        return ungroupNodes(params);
      case "create_component_set":
        return createComponentSet(params);
      case "swap_component":
        return swapComponent(params);
      case "detach_instance":
        return detachInstance(params);
      case "set_reactions":
        return setReactions(params);
      case "remove_reactions":
        return removeReactions(params);
      case "get_screenshot":
        return getScreenshot(params);
      case "export_frames_to_pdf":
        return exportFramesToPdf(params);
      case "generate_diagram":
        return generateDiagram(params);
      case "generate_screen":
        return generateScreen(params);
      default:
        throw new Error(`Unknown command: ${message.command}`);
    }
  }
  var PAGE_HINT_COMMANDS = /* @__PURE__ */ new Set(["get_node", "get_nodes_info", "get_design_context", "get_screenshot"]);
  async function preloadHintedPage(params, command) {
    if (typeof params.pageId !== "string" || !params.pageId) return;
    await ensurePageLoaded(findPage({ pageId: normalizeNodeId(params.pageId) }), { command });
  }
  async function loadPage(params) {
    const page = findPage(params);
    const result = await ensurePageLoaded(page, { command: "load_page" });
    return __spreadProps(__spreadValues({}, result), { name: page.name, childCount: page.children.length });
  }
  function postPluginStatus() {
    figma.ui.postMessage({
      type: "plugin_status",
      payload: {
        fileName: figma.root.name,
        pageId: figma.currentPage.id,
        pageName: figma.currentPage.name,
        selectionCount: figma.currentPage.selection.length,
        activity: getActivity(),
        lastLoadFailure: getLastLoadFailure(),
        // hidden: covered, minimized or behind another tab. Figma then loses its server connection after a while.
        figmaWindow: isWindowHidden() ? "hidden" : "visible"
      }
    });
  }
  async function getDocument(params) {
    var _a;
    const depth = clamp(Number((_a = params.depth) != null ? _a : 2), 0, 6);
    const ctx = createContext(parseDetail(params.detail));
    const pages = [];
    for (const page of figma.root.children) {
      try {
        if (depth > 0) await ensurePageLoaded(page, { command: "get_document" });
        pages.push(await serializeTree(page, depth, ctx));
      } catch (error) {
        pages.push({ id: page.id, name: page.name, type: "PAGE", error: errorText(error) });
      }
    }
    return { fileName: figma.root.name, pages };
  }
  function getMetadata() {
    return {
      fileName: figma.root.name,
      currentPage: {
        id: figma.currentPage.id,
        name: figma.currentPage.name
      },
      pages: getPages(),
      selectionCount: figma.currentPage.selection.length
    };
  }
  function getPages() {
    return figma.root.children.map((page) => ({
      id: page.id,
      name: page.name
    }));
  }
  async function getNodesInfo(params) {
    const ctx = createContext(parseDetail(params.detail));
    return readEach(getNodeIds(params), async (id) => {
      var _a;
      return serializeTree(await requireSceneNode(id), Number((_a = params.depth) != null ? _a : 1), ctx);
    });
  }
  async function readEach(nodeIds, read) {
    if (nodeIds.length === 0) throw new Error("nodeIds is required.");
    const failures = [];
    const results = await Promise.all(nodeIds.map(async (nodeId) => {
      try {
        return await read(nodeId);
      } catch (error) {
        failures.push(error);
        return { nodeId, error: errorText(error) };
      }
    }));
    if (failures.length === nodeIds.length) throw joinErrors(failures);
    return results;
  }
  function joinErrors(errors) {
    return errors.length === 1 ? errors[0] : new Error(Array.from(new Set(errors.map(errorText))).join(" | "));
  }
  function errorText(error) {
    return error instanceof Error ? error.message : String(error);
  }
  async function getDesignContext(params) {
    var _a;
    const depth = clamp(Number((_a = params.depth) != null ? _a : 2), 0, 6);
    const ctx = createContext(parseDetail(params.detail));
    const nodeIds = getNodeIds(params);
    if (Array.isArray(params.nodeIds)) return readEach(nodeIds, async (id) => serializeTree(await requireNode(id), depth, ctx));
    const { selection } = figma.currentPage;
    if (nodeIds.length === 0 && selection.length > 1) return Promise.all(selection.map((node) => serializeTree(node, depth, ctx)));
    const root = nodeIds.length > 0 ? await requireNode(nodeIds[0]) : selection[0] || figma.currentPage;
    return serializeTree(root, depth, ctx);
  }
  async function searchNodes(params) {
    var _a;
    const query = String(params.query || "");
    const ctx = createContext("compact");
    const found = await collectMatches(params, "search_nodes", {
      match: { query, types: nodeTypes(params.types) },
      limit: clamp(Number((_a = params.limit) != null ? _a : 50), 1, 500),
      toEntry: (node) => serializeTree(node, 0, ctx, false)
    });
    return __spreadValues({ query }, found);
  }
  async function collectMatches(params, command, options) {
    var _a;
    const { limit } = options;
    const offset = Math.max(0, Number((_a = params.offset) != null ? _a : 0) || 0);
    const manyRoots = getNodeIds(params).length > 1;
    const results = [];
    const pages = {};
    const seen = /* @__PURE__ */ new Set();
    const hiddenCache = /* @__PURE__ */ new Map();
    let skipped = 0;
    let hiddenSkipped = 0;
    const report = await runSearch(params, command, async (root) => {
      const page = pageOf(root);
      for (const node of findMatches(root, options.match)) {
        if (manyRoots) {
          if (seen.has(node.id)) continue;
          seen.add(node.id);
        }
        if (params.includeHidden === false && isHidden(node, hiddenCache)) {
          hiddenSkipped += 1;
          continue;
        }
        if (skipped < offset) {
          skipped += 1;
          continue;
        }
        if (results.length >= limit) return { done: true, more: true };
        const entry = await options.toEntry(node);
        if (isHidden(node, hiddenCache)) entry.hidden = true;
        if (!options.omitted) {
          if (page) {
            entry.page = page.id;
            pages[page.id] = page.name;
          }
          if (node.parent) entry.parentId = node.parent.id;
          const absoluteBounds = getAbsoluteBounds(node);
          if (absoluteBounds) entry.absoluteBounds = absoluteBounds;
        }
        if (manyRoots) entry.rootId = root.id;
        results.push(entry);
      }
      return { done: results.length >= limit, more: false };
    });
    return __spreadProps(__spreadValues(__spreadValues(__spreadValues(__spreadValues({
      count: results.length
    }, report), report.reason === "limit" ? { nextOffset: offset + results.length } : {}), hiddenSkipped > 0 ? { hiddenSkipped } : {}), options.omitted ? { omitted: options.omitted } : { pages }), {
      results
    });
  }
  async function scanTextNodes(params) {
    var _a;
    const minimal = params.detail === "minimal";
    const styleNames = /* @__PURE__ */ new Map();
    const styleName = (id) => {
      if (!styleNames.has(id)) {
        styleNames.set(id, (async () => {
          var _a2;
          try {
            return (_a2 = await figma.getStyleByIdAsync(id)) == null ? void 0 : _a2.name;
          } catch (e) {
            return void 0;
          }
        })());
      }
      return styleNames.get(id);
    };
    return collectMatches(params, "scan_text_nodes", {
      match: { types: /* @__PURE__ */ new Set(["TEXT"]) },
      limit: clamp(Number((_a = params.limit) != null ? _a : 500), 1, 2e3),
      omitted: minimal ? "detail is minimal: font, size, color, position, page and parent are left out" : void 0,
      toEntry: async (node) => {
        const entry = minimal ? { id: node.id, characters: node.characters } : await describeText(node);
        const textCase = safe(() => node.textCase);
        if (isMixed(textCase)) entry.textCase = "mixed";
        else if (textCase && textCase !== "ORIGINAL") entry.textCase = textCase;
        return entry;
      }
    });
    async function describeText(text) {
      const entry = {
        id: text.id,
        name: text.name,
        characters: text.characters,
        bounds: getBounds(text),
        fontName: isMixed(text.fontName) ? "mixed" : text.fontName,
        fontSize: isMixed(text.fontSize) ? "mixed" : text.fontSize
      };
      const textStyleId = text.textStyleId;
      if (isMixed(textStyleId)) entry.textStyle = "mixed";
      else if (typeof textStyleId === "string" && textStyleId) entry.textStyle = await styleName(textStyleId) || textStyleId;
      const fills = text.fills;
      if (isMixed(fills)) entry.fills = "mixed";
      else if (Array.isArray(fills) && fills.length > 0) entry.fills = serializePaints(fills);
      return entry;
    }
  }
  async function scanNodesByTypes(params) {
    var _a;
    const types = nodeTypes(params.types);
    if (!types) throw new Error("types must be a non-empty array.");
    const ctx = createContext("compact");
    const found = await collectMatches(params, "scan_nodes_by_types", {
      match: { types },
      limit: clamp(Number((_a = params.limit) != null ? _a : 500), 1, 2e3),
      toEntry: (node) => serializeTree(node, 0, ctx, false)
    });
    return __spreadValues({ types: Array.from(types) }, found);
  }
  async function getReactions(params) {
    const node = await requireNode(String(params.nodeId));
    const reactionsOf = (item) => safe(() => item.reactions) || [];
    const inside = typeof node.findAll === "function" ? node.findAll((item) => reactionsOf(item).length > 0) : [];
    return __spreadValues({
      nodeId: node.id,
      nodeName: node.name,
      reactions: reactionsOf(node)
    }, inside.length > 0 ? { nodesInsideWithReactions: inside.map((item) => ({ nodeId: item.id, nodeName: item.name })) } : {});
  }
  function getViewport() {
    const viewport = figma.viewport;
    return {
      center: viewport.center,
      zoom: viewport.zoom,
      bounds: viewport.bounds || void 0
    };
  }
  async function getFonts(params) {
    const used = /* @__PURE__ */ new Map();
    const hiddenCache = /* @__PURE__ */ new Map();
    let hiddenSkipped = 0;
    const report = await runSearch(params, "get_fonts", (root) => {
      for (const node of findMatches(root, { types: /* @__PURE__ */ new Set(["TEXT"]) })) {
        if (params.includeHidden === false && isHidden(node, hiddenCache)) {
          hiddenSkipped += 1;
          continue;
        }
        for (const fontName of fontsOf(node)) used.set(`${fontName.family}::${fontName.style}`, fontName);
      }
      return false;
    });
    let available;
    const listFonts = figma.listAvailableFontsAsync;
    if (typeof listFonts === "function" && params.includeAvailable === true) {
      available = await listFonts.call(figma);
    }
    return __spreadValues(__spreadValues({ used: Array.from(used.values()), available }, report), hiddenSkipped > 0 ? { hiddenSkipped } : {});
  }
  function fontsOf(text) {
    if (!isMixed(text.fontName)) return [text.fontName];
    const segments = safe(() => text.getStyledTextSegments(["fontName"]));
    return Array.isArray(segments) ? segments.map((segment) => segment.fontName) : [];
  }
  async function getStyles() {
    const paint = await getLocalStyles("Paint");
    const text = await getLocalStyles("Text");
    const effect = await getLocalStyles("Effect");
    const grid = await getLocalStyles("Grid");
    const ctx = createContext("compact");
    const describe = (styles) => Promise.all(styles.map(async (style) => __spreadProps(__spreadValues({}, serializeStyle(style)), { vars: await describeStyleVars(style, ctx) })));
    return {
      paintStyles: await describe(paint),
      textStyles: await describe(text),
      effectStyles: await describe(effect),
      gridStyles: await describe(grid)
    };
  }
  async function getVariableDefs(params = {}) {
    const api = getVariablesApi();
    if (!api) return { collections: [], variables: [], warning: "Variables API is not available in this Figma runtime." };
    if (typeof params.nodeId === "string" && params.nodeId) return getUsedVariableDefs(await requireNode(params.nodeId));
    const collections = await callMaybeAsync(api, "getLocalVariableCollections");
    const variables = await callMaybeAsync(api, "getLocalVariables");
    const ctx = createContext("compact");
    for (const collection of collections || []) ctx.collections.set(collection.id, Promise.resolve(collection));
    for (const variable of variables || []) ctx.variableObjects.set(variable.id, Promise.resolve(variable));
    return {
      collections: (collections || []).map((collection) => serializeVariableCollection(collection)),
      variables: await Promise.all((variables || []).map(async (variable) => __spreadProps(__spreadValues({}, serializeVariable(variable)), { values: await resolveVariableValues(variable, ctx) })))
    };
  }
  async function getUsedVariableDefs(root) {
    const ids = /* @__PURE__ */ new Set();
    await walk(root, async (node) => collectBoundVariableIds(node, ids));
    const ctx = createContext("full");
    const api = getVariablesApi();
    const variables = [];
    const collections = /* @__PURE__ */ new Map();
    for (const id of ids) {
      let variable = null;
      try {
        variable = await api.getVariableByIdAsync(id);
      } catch (e) {
        variable = null;
      }
      if (!variable) {
        variables.push({ id, unresolved: true });
        continue;
      }
      const info = await describeVariable(id, ctx);
      const entry = __spreadProps(__spreadValues({}, serializeVariable(variable)), { values: await resolveVariableValues(variable, ctx) });
      if (info == null ? void 0 : info.collection) entry.collection = info.collection;
      if (variable.remote === true) entry.remote = true;
      variables.push(entry);
      const collectionId = variable.variableCollectionId;
      if (collectionId && !collections.has(collectionId)) {
        try {
          const collection = await api.getVariableCollectionByIdAsync(collectionId);
          if (collection) {
            const serialized = serializeVariableCollection(collection);
            if (collection.remote === true) serialized.remote = true;
            collections.set(collectionId, serialized);
          }
        } catch (e) {
        }
      }
    }
    return { nodeId: root.id, collections: Array.from(collections.values()), variables };
  }
  async function getLocalComponents() {
    var _a;
    const nodes = [];
    const types = /* @__PURE__ */ new Set(["COMPONENT_SET", "COMPONENT"]);
    const report = await searchPages(figma.root.children, (page) => {
      for (const node of findMatches(page, { types })) nodes.push(node);
      return false;
    }, { command: "get_local_components", timeBudgetMs: COMPONENT_BUDGET_MS });
    const components = [];
    for (const node of nodes) {
      if (node.type === "COMPONENT" && ((_a = node.parent) == null ? void 0 : _a.type) === "COMPONENT_SET") continue;
      components.push(await summarizeComponent(node));
    }
    return report.truncated ? { components, truncated: true, reason: report.reason, skippedPages: report.skippedPages } : { components };
  }
  var COMPONENT_BUDGET_MS = 24e4;
  async function getAnnotations(params) {
    const annotations = [];
    const pluginKeys = (node) => (safe(() => node.getPluginDataKeys()) || []).filter((key) => key.toLowerCase().includes("annotation"));
    const notes = (node) => {
      const list = safe(() => node.annotations);
      return Array.isArray(list) ? list : [];
    };
    const isAnnotated = (node) => notes(node).length > 0 || pluginKeys(node).length > 0;
    let categories;
    const report = await runSearch(params, "get_annotations", async (root) => {
      const anyRoot = root;
      const nodes = typeof anyRoot.findAll === "function" ? [...anyRoot.findAll(isAnnotated)] : [];
      if (root.type !== "PAGE" && isAnnotated(anyRoot)) nodes.unshift(anyRoot);
      for (const node of nodes) {
        const entry = { nodeId: node.id, nodeName: node.name };
        if (isHidden(node)) entry.hidden = true;
        const own = notes(node);
        if (own.some((note) => note.categoryId) && !categories) categories = await annotationCategories();
        entry.annotations = own.map((note) => __spreadProps(__spreadValues({}, note), { category: note.categoryId ? categories == null ? void 0 : categories.get(note.categoryId) : void 0 }));
        const keys = pluginKeys(node);
        if (keys.length > 0) entry.pluginData = Object.fromEntries(keys.map((key) => [key, node.getPluginData(key)]));
        annotations.push(entry);
      }
      return false;
    });
    return __spreadValues({ annotations }, report);
  }
  async function annotationCategories() {
    try {
      const list = await figma.annotations.getAnnotationCategoriesAsync();
      return new Map(list.map((category) => [category.id, category.label]));
    } catch (e) {
      return /* @__PURE__ */ new Map();
    }
  }
  async function exportTokens() {
    const styles = await getStyles();
    const variables = await getVariableDefs();
    return { styles, variables };
  }
  async function getLibraries(params) {
    const components = await getLocalComponents();
    const styles = await getStyles();
    const variables = await getVariableDefs();
    const fonts = await getFonts({ nodeId: params.nodeId, includeAvailable: params.includeAvailableFonts === true });
    return {
      metadata: getMetadata(),
      pages: getPages(),
      components: components.components,
      componentsTruncated: components.truncated,
      componentsSkippedPages: components.skippedPages,
      styles,
      variables,
      fonts
    };
  }
  async function searchDesignSystem(params) {
    var _a;
    const query = String(params.query || "");
    const folded = foldText(query);
    const limit = clamp(Number((_a = params.limit) != null ? _a : 50), 1, 500);
    const types = Array.isArray(params.types) && params.types.length > 0 ? new Set(params.types.map(String)) : null;
    const wants = (...names) => !types || names.some((name) => types.has(name));
    const results = {
      component: [],
      paintStyle: [],
      textStyle: [],
      effectStyle: [],
      gridStyle: [],
      variable: [],
      font: [],
      page: []
    };
    const matches = {};
    let total = 0;
    const add = (type, items) => {
      if (!wants(type)) return;
      for (const item of items) {
        if (folded && !foldText(String(item.name || "")).includes(folded)) continue;
        matches[type] = (matches[type] || 0) + 1;
        if (total >= limit) continue;
        results[type].push(__spreadValues({ type }, item));
        total += 1;
      }
    };
    let skippedPages;
    if (wants("component")) {
      const local = await getLocalComponents();
      skippedPages = local.skippedPages;
      add("component", local.components);
    }
    if (wants("paintStyle", "textStyle", "effectStyle", "gridStyle")) {
      const styles = await getStyles();
      add("paintStyle", styles.paintStyles);
      add("textStyle", styles.textStyles);
      add("effectStyle", styles.effectStyles);
      add("gridStyle", styles.gridStyles);
    }
    if (wants("variable")) add("variable", (await getVariableDefs()).variables);
    let fontsFrom;
    if (wants("font")) {
      fontsFrom = { scope: "page", id: figma.currentPage.id, name: figma.currentPage.name };
      add("font", (await getFonts({})).used.map(({ family, style }) => ({ name: `${family} ${style}`.trim(), family, style })));
    }
    add("page", getPages());
    const matched = Object.values(matches).reduce((sum, count) => sum + count, 0);
    return {
      query,
      types: types ? Array.from(types) : void 0,
      count: total,
      truncated: matched > total || skippedPages !== void 0,
      matches,
      skippedPages,
      fontsFrom,
      results
    };
  }
  async function createFrame(params) {
    checkAutoLayout(params, "NONE");
    const parent = await getParentNode(params.parentId);
    const frame = figma.createFrame();
    frame.name = String(params.name || "Frame");
    setNodePositionAndSize(frame, params, 360, 240);
    if (params.fillColor !== null) frame.fills = [makeSolidPaint(String(params.fillColor || "#FFFFFF"))];
    applyAutoLayout(frame, params);
    parent.appendChild(frame);
    selectAndCommit([frame], true);
    return serializeNode(frame, 1, "compact");
  }
  async function createRectangle(params) {
    const parent = await getParentNode(params.parentId);
    const rect = figma.createRectangle();
    rect.name = String(params.name || "Rectangle");
    setNodePositionAndSize(rect, params, 240, 120);
    rect.fills = [makeSolidPaint(String(params.fillColor || "#18A0FB"))];
    if (params.cornerRadius != null) rect.cornerRadius = Number(params.cornerRadius);
    parent.appendChild(rect);
    selectAndCommit([rect]);
    return serializeNode(rect, 0, "compact");
  }
  async function createEllipse(params) {
    const parent = await getParentNode(params.parentId);
    const ellipse = figma.createEllipse();
    ellipse.name = String(params.name || "Ellipse");
    setNodePositionAndSize(ellipse, params, 120, 120);
    ellipse.fills = [makeSolidPaint(String(params.fillColor || "#18A0FB"))];
    parent.appendChild(ellipse);
    selectAndCommit([ellipse]);
    return serializeNode(ellipse, 0, "compact");
  }
  async function createText(params) {
    var _a, _b, _c;
    const parent = await getParentNode(params.parentId);
    const loadedFontName = await loadRequestedFont(params);
    const textNode = figma.createText();
    textNode.fontName = loadedFontName;
    textNode.fontSize = Number((_a = params.fontSize) != null ? _a : 16);
    textNode.characters = String(params.text || "");
    textNode.name = String(params.name || params.text || "Text");
    textNode.x = Number((_b = params.x) != null ? _b : 0);
    textNode.y = Number((_c = params.y) != null ? _c : 0);
    if (params.width != null && "resize" in textNode) {
      textNode.resize(Number(params.width), textNode.height);
    }
    textNode.fills = [makeSolidPaint(String(params.fillColor || "#111827"))];
    parent.appendChild(textNode);
    selectAndCommit([textNode]);
    return serializeNode(textNode, 0, "full");
  }
  async function importImage(params) {
    const parent = await getParentNode(params.parentId);
    const data = String(params.imageData || params.base64 || "");
    if (!data) throw new Error("imageData is required.");
    const image = figma.createImage(base64ToBytes(data));
    const rect = figma.createRectangle();
    rect.name = String(params.name || "Image");
    setNodePositionAndSize(rect, params, 200, 200);
    rect.fills = [{ type: "IMAGE", imageHash: image.hash, scaleMode: String(params.scaleMode || "FILL") }];
    parent.appendChild(rect);
    selectAndCommit([rect]);
    return serializeNode(rect, 0, "compact");
  }
  async function createComponent(params) {
    const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
    let component;
    if (typeof figma.createComponentFromNode === "function") {
      component = figma.createComponentFromNode(node);
    } else {
      if (node.type !== "FRAME") throw new Error("create_component requires a FRAME node in this Figma runtime.");
      const frame = node;
      const parent = frame.parent;
      const index = parent && "children" in parent ? parent.children.indexOf(frame) : -1;
      component = figma.createComponent();
      component.name = String(params.name || frame.name);
      component.resize(frame.width, frame.height);
      component.x = frame.x;
      component.y = frame.y;
      component.fills = frame.fills;
      for (const child of [...frame.children]) component.appendChild(child);
      if (parent && index >= 0) parent.insertChild(index, component);
      frame.remove();
    }
    if (params.name) component.name = String(params.name);
    selectAndCommit([component], true);
    return serializeNode(component, 1, "compact");
  }
  async function createSection(params) {
    var _a, _b, _c, _d;
    const section = figma.createSection();
    section.name = String(params.name || "Section");
    section.x = Number((_a = params.x) != null ? _a : 0);
    section.y = Number((_b = params.y) != null ? _b : 0);
    section.resizeWithoutConstraints(Number((_c = params.width) != null ? _c : 1600), Number((_d = params.height) != null ? _d : 1200));
    selectAndCommit([section], true);
    return serializeNode(section, 0, "compact");
  }
  async function createScreenFrames(params) {
    var _a, _b, _c, _d, _e, _f, _g, _h;
    const projectName = String(params.projectName || "Untitled");
    const screens = Array.isArray(params.screens) ? params.screens : [];
    if (screens.length === 0) throw new Error("screens array is required.");
    const frameWidth = Number((_a = params.frameWidth) != null ? _a : 1440);
    const frameHeight = Number((_b = params.frameHeight) != null ? _b : 1024);
    const startX = Number((_c = params.startX) != null ? _c : 0);
    const startY = Number((_d = params.startY) != null ? _d : 0);
    const gap = Number((_e = params.gap) != null ? _e : 160);
    const columns = Math.max(1, Number((_f = params.columns) != null ? _f : 3));
    const fillColor = String(params.fillColor || "#FFFFFF");
    const created = [];
    const entries = [];
    let section = null;
    if (params.sectionName) {
      section = figma.createSection();
      section.name = String(params.sectionName);
      section.x = startX - 80;
      section.y = startY - 80;
    }
    for (let index = 0; index < screens.length; index += 1) {
      const screen = screens[index];
      const col = index % columns;
      const row = Math.floor(index / columns);
      const width = Number((_g = screen.width) != null ? _g : frameWidth);
      const height = Number((_h = screen.height) != null ? _h : frameHeight);
      const key = String(screen.key || `screen-${index + 1}`);
      const title = String(screen.title || key);
      const frame = figma.createFrame();
      frame.name = `${String(index + 1).padStart(2, "0")} ${title}`;
      frame.x = startX + col * (frameWidth + gap);
      frame.y = startY + row * (frameHeight + gap);
      frame.resize(width, height);
      frame.fills = [makeSolidPaint(fillColor)];
      frame.setPluginData("screenKey", key);
      if (screen.route) frame.setPluginData("route", String(screen.route));
      if (screen.type) frame.setPluginData("screenType", String(screen.type));
      created.push(frame);
      entries.push({
        key,
        title,
        route: screen.route ? String(screen.route) : void 0,
        type: screen.type ? String(screen.type) : void 0,
        index: index + 1,
        figmaNodeId: frame.id,
        figmaName: frame.name,
        pageId: figma.currentPage.id,
        x: frame.x,
        y: frame.y,
        width,
        height
      });
    }
    if (section) {
      const rows = Math.ceil(screens.length / columns);
      section.resizeWithoutConstraints(columns * frameWidth + (columns - 1) * gap + 160, rows * frameHeight + (rows - 1) * gap + 160);
      created.unshift(section);
    }
    selectAndCommit(created, true);
    return { projectName, pageId: figma.currentPage.id, pageName: figma.currentPage.name, sectionId: section && section.id, screens: entries };
  }
  async function setText(nodeId, text) {
    const node = await requireNode(nodeId);
    if (node.type !== "TEXT") throw new Error(`Node ${nodeId} is ${node.type}, not TEXT.`);
    await loadExistingFonts(node);
    node.characters = text;
    selectAndCommit([node]);
    return serializeNode(node, 0, "full");
  }
  async function setFills(params) {
    const color = params.color || params.fillColor;
    if (!color) throw new Error("color is required.");
    const paint = makeSolidPaint(String(color), numberOrUndefined(params.opacity));
    return mutateNodes(params, "set_fills", (node) => {
      requireMixin(node, "fills", "fills");
      if (params.mode === "append" && isMixed(node.fills)) throw new Error("Parts of this text have different fills; append is not possible.");
      node.fills = params.mode === "append" && Array.isArray(node.fills) ? [...node.fills, paint] : [paint];
      return { fills: serializePaints(node.fills) };
    });
  }
  async function setStrokes(params) {
    const color = params.color || params.strokeColor;
    if (!color && params.strokeWeight == null) throw new Error("color or strokeWeight is required.");
    const paint = color ? makeSolidPaint(String(color), numberOrUndefined(params.opacity)) : null;
    return mutateNodes(params, "set_strokes", (node) => {
      requireMixin(node, "strokes", "strokes");
      if (paint) node.strokes = params.mode === "append" && Array.isArray(node.strokes) ? [...node.strokes, paint] : [paint];
      if (params.strokeWeight != null && "strokeWeight" in node) node.strokeWeight = Number(params.strokeWeight);
      return { strokes: serializePaints(node.strokes), strokeWeight: isMixed(node.strokeWeight) ? "mixed" : node.strokeWeight };
    });
  }
  async function moveNodes(params) {
    requireOneOf(params, ["x", "y"]);
    return mutateNodes(params, "move_nodes", (node) => {
      requireMixin(node, "x", "position");
      if (params.x != null) node.x = Number(params.x);
      if (params.y != null) node.y = Number(params.y);
      return { x: node.x, y: node.y };
    });
  }
  async function resizeNodes(params) {
    requireOneOf(params, ["width", "height"]);
    return mutateNodes(params, "resize_nodes", (node) => {
      var _a, _b;
      if (typeof node.resize !== "function") throw new Error("Node does not support resize.");
      node.resize(Number((_a = params.width) != null ? _a : node.width), Number((_b = params.height) != null ? _b : node.height));
      return { width: node.width, height: node.height };
    });
  }
  async function renameNode(params) {
    const node = await requireNode(String(params.nodeId || getNodeIds(params)[0]));
    node.name = String(params.name || "");
    selectAndCommit([node]);
    return serializeNode(node, 0, "compact");
  }
  async function cloneNode(params) {
    const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
    if (typeof node.clone !== "function") throw new Error("Node does not support clone.");
    const clone = node.clone();
    if (params.x != null && "x" in clone) clone.x = Number(params.x);
    if (params.y != null && "y" in clone) clone.y = Number(params.y);
    if (params.parentId) {
      const parent = await getParentNode(params.parentId);
      parent.appendChild(clone);
    }
    selectAndCommit([clone], true);
    return serializeNode(clone, 1, "compact");
  }
  async function setOpacity(params) {
    return mutateNodes(params, "set_opacity", (node) => {
      requireMixin(node, "opacity", "opacity");
      node.opacity = clamp(Number(params.opacity), 0, 1);
      return { opacity: node.opacity };
    });
  }
  async function setCornerRadius(params) {
    const corners = ["topLeftRadius", "topRightRadius", "bottomLeftRadius", "bottomRightRadius"].filter((key) => params[key] != null);
    if (corners.length === 0) requireOneOf(params, ["cornerRadius"]);
    return mutateNodes(params, "set_corner_radius", (node) => {
      requireMixin(node, "cornerRadius", "corner radius");
      for (const corner of corners) requireMixin(node, corner, corner);
      if (params.cornerRadius != null) node.cornerRadius = Number(params.cornerRadius);
      for (const corner of corners) node[corner] = Number(params[corner]);
      return { cornerRadius: isMixed(node.cornerRadius) ? "mixed" : node.cornerRadius };
    });
  }
  async function setAutoLayout(params) {
    const nodes = await requireSceneNodes(getNodeIds(params));
    for (const node of nodes) {
      if (!("layoutMode" in node)) throw new Error(`Node ${node.id} does not support auto layout.`);
      checkAutoLayout(params, String(node.layoutMode));
    }
    for (const node of nodes) applyAutoLayout(node, params);
    selectAndCommit(nodes);
    const results = await Promise.all(nodes.map((node) => serializeNode(node, 0, "full")));
    return results.length === 1 ? results[0] : { count: results.length, results };
  }
  async function deleteNodes(params) {
    const nodes = await requireSceneNodes(getNodeIds(params));
    const results = nodes.map((node) => ({ nodeId: node.id, nodeName: node.name, removed: true }));
    for (const node of nodes) if (!node.removed) node.remove();
    figma.commitUndo();
    return { count: results.length, results };
  }
  async function setVisible(params) {
    return mutateNodes(params, "set_visible", (node) => {
      requireMixin(node, "visible", "visibility");
      node.visible = Boolean(params.visible);
      return { visible: node.visible };
    });
  }
  async function setLocked(params, locked) {
    return mutateNodes(params, locked ? "lock_nodes" : "unlock_nodes", (node) => {
      requireMixin(node, "locked", "locking");
      node.locked = locked;
      return { locked: node.locked };
    });
  }
  async function rotateNodes(params) {
    return mutateNodes(params, "rotate_nodes", (node) => {
      var _a;
      requireMixin(node, "rotation", "rotation");
      node.rotation = Number((_a = params.rotation) != null ? _a : 0);
      return { rotation: node.rotation };
    });
  }
  async function reorderNodes(params) {
    const order = String(params.order || "bringToFront");
    return mutateNodes(params, "reorder_nodes", (node) => {
      const parent = node.parent;
      if (!parent || !("children" in parent) || typeof parent.insertChild !== "function") throw new Error("Node has no reorderable parent.");
      const indexNow = () => parent.children.findIndex((child) => child.id === node.id);
      const last = parent.children.length - 1;
      const currentIndex = indexNow();
      const targetIndex = order === "sendToBack" ? 0 : order === "bringForward" ? Math.min(currentIndex + 1, last) : order === "sendBackward" ? Math.max(currentIndex - 1, 0) : last;
      if (targetIndex === last) parent.appendChild(node);
      else {
        parent.insertChild(targetIndex, node);
        if (indexNow() < targetIndex) parent.insertChild(targetIndex + 1, node);
      }
      return { order, index: indexNow() };
    });
  }
  async function setBlendMode(params) {
    return mutateNodes(params, "set_blend_mode", (node) => {
      requireMixin(node, "blendMode", "blend mode");
      node.blendMode = String(params.blendMode || "NORMAL");
      return { blendMode: node.blendMode };
    });
  }
  async function setConstraints(params) {
    requireOneOf(params, ["horizontal", "vertical"]);
    return mutateNodes(params, "set_constraints", (node) => {
      requireMixin(node, "constraints", "constraints");
      node.constraints = {
        horizontal: String(params.horizontal || node.constraints.horizontal || "MIN"),
        vertical: String(params.vertical || node.constraints.vertical || "MIN")
      };
      return { constraints: node.constraints };
    });
  }
  async function measureSpacing(params) {
    const nodes = await getNodesForMeasurement(params);
    const items = nodes.map((node) => {
      const bounds = requireBounds(node);
      return {
        nodeId: node.id,
        nodeName: node.name,
        type: node.type,
        hidden: isHidden(node) || void 0,
        absoluteBounds: bounds,
        bounds: getBounds(node),
        center: {
          x: round(bounds.x + bounds.width / 2),
          y: round(bounds.y + bounds.height / 2)
        }
      };
    });
    const pairs = [];
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i];
        const b = items[j];
        const aRight = a.absoluteBounds.x + a.absoluteBounds.width;
        const bRight = b.absoluteBounds.x + b.absoluteBounds.width;
        const aBottom = a.absoluteBounds.y + a.absoluteBounds.height;
        const bBottom = b.absoluteBounds.y + b.absoluteBounds.height;
        const overlapX = a.absoluteBounds.x < bRight && b.absoluteBounds.x < aRight;
        const overlapY = a.absoluteBounds.y < bBottom && b.absoluteBounds.y < aBottom;
        pairs.push({
          a: a.nodeId,
          b: b.nodeId,
          horizontalGap: overlapX ? 0 : round(aRight <= b.absoluteBounds.x ? b.absoluteBounds.x - aRight : a.absoluteBounds.x - bRight),
          verticalGap: overlapY ? 0 : round(aBottom <= b.absoluteBounds.y ? b.absoluteBounds.y - aBottom : a.absoluteBounds.y - bBottom),
          overlaps: overlapX && overlapY,
          alignmentDelta: {
            left: round(b.absoluteBounds.x - a.absoluteBounds.x),
            centerX: round(b.center.x - a.center.x),
            right: round(bRight - aRight),
            top: round(b.absoluteBounds.y - a.absoluteBounds.y),
            centerY: round(b.center.y - a.center.y),
            bottom: round(bBottom - aBottom)
          }
        });
      }
    }
    const union = getBoundsUnion(nodes);
    return {
      count: items.length,
      union,
      nodes: items,
      pairs: params.includeOverlaps === false ? pairs.map((_a) => {
        var _b = _a, { overlaps } = _b, pair = __objRest(_b, ["overlaps"]);
        return pair;
      }) : pairs
    };
  }
  async function alignDistribute(params) {
    const nodes = await getNodesFromParamsOrSelection(params);
    if (nodes.length === 0) throw new Error("No nodes selected or provided.");
    const align = params.align ? String(params.align) : "";
    const distribute = params.distribute ? String(params.distribute) : "";
    if (!align && !distribute) throw new Error("align or distribute is required.");
    const bounds = nodes.map((node) => requireBounds(node));
    const union = getBoundsUnion(nodes);
    if (!union) throw new Error("Nodes do not have measurable bounds.");
    if (align) {
      nodes.forEach((node, index) => {
        const box = bounds[index];
        if (align === "left") moveBy(node, "x", union.x - box.x);
        else if (align === "centerX") moveBy(node, "x", union.x + union.width / 2 - (box.x + box.width / 2));
        else if (align === "right") moveBy(node, "x", union.x + union.width - (box.x + box.width));
        else if (align === "top") moveBy(node, "y", union.y - box.y);
        else if (align === "centerY") moveBy(node, "y", union.y + union.height / 2 - (box.y + box.height / 2));
        else if (align === "bottom") moveBy(node, "y", union.y + union.height - (box.y + box.height));
      });
    }
    if (distribute) {
      if (nodes.length < 2) throw new Error("At least two nodes are required to distribute.");
      const axis = distribute === "vertical" ? "y" : "x";
      const size = distribute === "vertical" ? "height" : "width";
      const sorted = [...nodes].sort((a, b) => requireBounds(a)[axis] - requireBounds(b)[axis]);
      if (params.spacing != null) {
        let cursor = requireBounds(sorted[0])[axis];
        for (const node of sorted) {
          const box = requireBounds(node);
          moveBy(node, axis, cursor - box[axis]);
          cursor += box[size] + Number(params.spacing);
        }
      } else {
        const sortedBounds = sorted.map(requireBounds);
        const first = sortedBounds[0];
        const last = sortedBounds[sortedBounds.length - 1];
        const span = last[axis] + last[size] - first[axis];
        const totalSize = sortedBounds.reduce((sum, box) => sum + box[size], 0);
        const gap = (span - totalSize) / Math.max(1, sorted.length - 1);
        let cursor = first[axis];
        sorted.forEach((node) => {
          const box = requireBounds(node);
          moveBy(node, axis, cursor - box[axis]);
          cursor += box[size] + gap;
        });
      }
    }
    selectAndCommit(nodes);
    return {
      count: nodes.length,
      align: align || void 0,
      distribute: distribute || void 0,
      spacing: params.spacing,
      nodes: nodes.map((node) => ({ nodeId: node.id, nodeName: node.name, bounds: getBounds(node) }))
    };
  }
  function moveBy(node, axis, distance2) {
    if (distance2 !== 0) node[axis] += distance2;
  }
  async function setLayoutGrid(params) {
    var _a;
    const nodes = await getNodesFromParamsOrSelection(params);
    if (nodes.length === 0) throw new Error("nodeId or current selection is required.");
    for (const node of nodes) {
      if (!("layoutGrids" in node)) throw new Error(`Node ${node.id} does not support layout grids.`);
    }
    const grid = parseLayoutGrid(__spreadProps(__spreadValues({}, params), { offset: (_a = params.offset) != null ? _a : params.margin }));
    for (const node of nodes) node.layoutGrids = [grid];
    selectAndCommit(nodes);
    const results = nodes.map((node) => ({ nodeId: node.id, nodeName: node.name, layoutGrids: node.layoutGrids }));
    return results.length === 1 ? results[0] : { count: results.length, results };
  }
  async function reparentNodes(params) {
    const parent = await getParentNode(params.parentId);
    return mutateNodes(params, "reparent_nodes", (node) => {
      parent.appendChild(node);
      return { parentId: parent.id };
    }, false);
  }
  async function batchRenameNodes(params) {
    var _a;
    const nodes = await requireSceneNodes(getNodeIds(params));
    const pattern = String(params.pattern || "");
    const replacement = String(params.replacement || "");
    const prefix = String(params.prefix || "");
    const suffix = String(params.suffix || "");
    const start = Number((_a = params.start) != null ? _a : 1);
    const results = nodes.map((node, index) => {
      const oldName = node.name;
      let newName = oldName;
      if (pattern) newName = params.regex === false ? oldName.split(pattern).join(replacement) : oldName.replace(new RegExp(pattern, "g"), replacement);
      if (prefix || suffix) newName = `${prefix}${newName}${suffix}`;
      if (params.numbered === true) newName = `${newName} ${start + index}`;
      node.name = newName;
      return { nodeId: node.id, oldName, newName };
    });
    selectAndCommit(nodes);
    return { count: results.length, results };
  }
  async function findReplaceText(params) {
    const root = params.nodeId ? await requireNode(String(params.nodeId)) : figma.currentPage;
    const find = String(params.find || params.query || "");
    const replace = String(params.replace || params.replacement || "");
    if (!find) throw new Error("find is required.");
    const matcher = params.regex === true ? new RegExp(find, "g") : null;
    const results = [];
    const errors = [];
    await walk(root, async (node) => {
      if (node.type !== "TEXT") return;
      const text = node;
      const original = text.characters;
      const edits = findEdits(original, find, matcher, replace);
      const next = applyEdits(original, edits);
      if (next === original) return;
      try {
        await loadExistingFonts(text);
        replaceRanges(text, edits, next);
        results.push({ nodeId: text.id, nodeName: text.name, oldText: original, newText: next });
      } catch (error) {
        errors.push({ nodeId: text.id, nodeName: text.name, error: errorText(error) });
      }
    });
    figma.commitUndo();
    return __spreadValues({ count: results.length, results }, errors.length > 0 ? { errors } : {});
  }
  function findEdits(original, find, matcher, replace) {
    const edits = [];
    if (matcher) {
      original.replace(matcher, (...args) => {
        const groups = typeof args[args.length - 1] === "object" ? args.pop() : void 0;
        const start = args[args.length - 2];
        const match = args[0];
        edits.push({ start, end: start + match.length, text: expandReplacement(replace, original, start, args.slice(0, -2), groups) });
        return match;
      });
      return edits;
    }
    for (let at = original.indexOf(find); at >= 0; at = original.indexOf(find, at + find.length)) edits.push({ start: at, end: at + find.length, text: replace });
    return edits;
  }
  function expandReplacement(template, original, start, captures, groups) {
    return template.replace(/\$(?:([$&`'])|(\d{1,2})|<([^>]*)>)/g, (token, symbol, digits, name) => {
      var _a, _b, _c;
      const match = captures[0];
      if (symbol === "$") return "$";
      if (symbol === "&") return match;
      if (symbol === "`") return original.slice(0, start);
      if (symbol === "'") return original.slice(start + match.length);
      if (name !== void 0) return groups ? (_a = groups[name]) != null ? _a : "" : token;
      const isGroup = (value) => value >= 1 && value < captures.length;
      if (isGroup(Number(digits))) return (_b = captures[Number(digits)]) != null ? _b : "";
      if (digits.length === 2 && isGroup(Number(digits[0]))) return ((_c = captures[Number(digits[0])]) != null ? _c : "") + digits[1];
      return token;
    });
  }
  function applyEdits(original, edits) {
    let out = "";
    let at = 0;
    for (const edit of edits) {
      out += original.slice(at, edit.start) + edit.text;
      at = edit.end;
    }
    return out + original.slice(at);
  }
  function replaceRanges(text, edits, next) {
    if (typeof text.insertCharacters !== "function" || typeof text.deleteCharacters !== "function") {
      text.characters = next;
      return;
    }
    for (const edit of [...edits].reverse()) {
      if (edit.text) text.insertCharacters(edit.end, edit.text, edit.end > 0 ? "BEFORE" : "AFTER");
      if (edit.end > edit.start) text.deleteCharacters(edit.start, edit.end);
    }
  }
  async function setEffects(params) {
    if (!Array.isArray(params.effects)) throw new Error("effects is required; pass [] to remove all effects.");
    const effects = parseEffects(params.effects);
    return mutateNodes(params, "set_effects", (node) => {
      requireMixin(node, "effects", "effects");
      node.effects = effects;
      return { effects: node.effects };
    });
  }
  async function createPaintStyle(params) {
    const style = figma.createPaintStyle();
    style.name = String(params.name || "Paint Style");
    style.paints = [makeSolidPaint(String(params.color || params.fillColor || "#18A0FB"), numberOrUndefined(params.opacity))];
    if (params.description) style.description = String(params.description);
    return serializeStyle(style);
  }
  async function createTextStyle(params) {
    const fontName = await loadRequestedFont(params);
    const style = figma.createTextStyle();
    style.name = String(params.name || "Text Style");
    style.fontName = fontName;
    if (params.fontSize != null) style.fontSize = Number(params.fontSize);
    if (params.lineHeight != null) style.lineHeight = { unit: "PIXELS", value: Number(params.lineHeight) };
    if (params.description) style.description = String(params.description);
    return serializeStyle(style);
  }
  async function createEffectStyle(params) {
    const style = figma.createEffectStyle();
    style.name = String(params.name || "Effect Style");
    style.effects = parseEffects(params.effects);
    if (params.description) style.description = String(params.description);
    return serializeStyle(style);
  }
  async function createGridStyle(params) {
    const style = figma.createGridStyle();
    style.name = String(params.name || "Grid Style");
    style.layoutGrids = [parseLayoutGrid(params)];
    if (params.description) style.description = String(params.description);
    return serializeStyle(style);
  }
  async function updatePaintStyle(params) {
    const style = await findStyle(params, ["PAINT"]);
    if (!style) throw new Error("Paint style not found.");
    const color = params.color || params.fillColor;
    const opacity = numberOrUndefined(params.opacity);
    if (!color && opacity === void 0 && !params.name) throw new Error("Nothing to update: give name, color or opacity.");
    const paints = color ? [makeSolidPaint(String(color), opacity)] : opacity !== void 0 ? style.paints.map((paint) => __spreadProps(__spreadValues({}, paint), { opacity })) : void 0;
    if (params.name) style.name = String(params.name);
    if (paints) style.paints = paints;
    return serializeStyle(style);
  }
  async function deleteStyle(params) {
    const style = await findStyle(params);
    if (!style || typeof style.remove !== "function") throw new Error("Style not found.");
    const result = serializeStyle(style);
    style.remove();
    return { deleted: true, style: result };
  }
  var STYLE_TARGETS = {
    paint: { type: "PAINT", field: "fillStyleId" },
    fill: { type: "PAINT", field: "fillStyleId" },
    stroke: { type: "PAINT", field: "strokeStyleId" },
    text: { type: "TEXT", field: "textStyleId" },
    effect: { type: "EFFECT", field: "effectStyleId" },
    grid: { type: "GRID", field: "gridStyleId" }
  };
  async function applyStyleToNode(params) {
    const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
    const requested = params.styleType ? String(params.styleType).toLowerCase() : void 0;
    if (requested && !STYLE_TARGETS[requested]) throw new Error(`Unsupported styleType: ${requested}. Use one of: ${Object.keys(STYLE_TARGETS).join(", ")}.`);
    const style = await findStyle(params, requested ? [STYLE_TARGETS[requested].type] : void 0);
    if (!style) throw new Error("Style not found.");
    const { field } = STYLE_TARGETS[requested || inferStyleType(style)];
    if (style.type === "TEXT") await figma.loadFontAsync(style.fontName);
    const setter = node[`set${field[0].toUpperCase()}${field.slice(1)}Async`];
    if (typeof setter !== "function") throw new Error(`Node ${node.id} (${node.type}) does not support ${field}.`);
    await setter.call(node, style.id);
    selectAndCommit([node]);
    return serializeNode(node, 0, "full");
  }
  async function bindVariableToNode(params) {
    const api = getVariablesApi();
    if (!api) throw new Error("Variables API is not available in this Figma runtime.");
    const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
    const variable = await getVariable(String(params.variableId || params.variableName || ""));
    const field = String(params.field || params.property || "fills");
    const anyNode = node;
    if (field === "fills" || field === "strokes") {
      requireMixin(anyNode, field, field);
      if (variable.resolvedType !== "COLOR") throw new Error(`${field} needs a COLOR variable; "${variable.name}" is ${variable.resolvedType}.`);
      if (isMixed(anyNode[field])) throw new Error(`Parts of this text have different ${field}; bind them in Figma.`);
      const paints = [...anyNode[field]];
      const solid = paints.map((paint) => paint.type).lastIndexOf("SOLID");
      if (solid < 0 && paints.length > 0) throw new Error(`Node has no solid color in ${field} to bind the variable to.`);
      const bound = api.setBoundVariableForPaint(solid < 0 ? makeSolidPaint("#000000") : paints[solid], "color", variable);
      paints.splice(Math.max(0, solid), 1, bound);
      anyNode[field] = paints;
    } else {
      if (typeof anyNode.setBoundVariable !== "function") throw new Error("Node does not support variable binding.");
      if (node.type === "TEXT") await loadExistingFonts(node);
      anyNode.setBoundVariable(field, variable);
    }
    selectAndCommit([node]);
    return { nodeId: node.id, field, variable: serializeVariable(variable) };
  }
  async function createVariableCollection(params) {
    const api = requireVariablesApi();
    const collection = api.createVariableCollection(String(params.name || "Collection"));
    return serializeVariableCollection(collection);
  }
  async function addVariableMode(params) {
    const collection = await getVariableCollection(String(params.collectionId || params.collectionName || ""));
    const modeId = collection.addMode(String(params.modeName || params.name || "Mode"));
    return serializeVariableCollection(collection, modeId);
  }
  async function createVariable(params) {
    const api = requireVariablesApi();
    const collection = await getVariableCollection(String(params.collectionId || params.collectionName || ""));
    const type = String(params.resolvedType || params.type || "COLOR").toUpperCase();
    const variable = api.createVariable(String(params.name || "Variable"), collection, type === "NUMBER" ? "FLOAT" : type);
    return serializeVariable(variable);
  }
  async function setVariableValue(params) {
    const collectionRef = String(params.collectionId || params.collectionName || "");
    const named = collectionRef ? await getVariableCollection(collectionRef) : void 0;
    const variable = await getVariable(String(params.variableId || params.variableName || ""), named == null ? void 0 : named.id);
    const collection = named || await getVariableCollection(variable.variableCollectionId);
    const modeRef = String(params.modeId || params.modeName || collection.defaultModeId);
    const mode = collection.modes.find((item) => item.modeId === modeRef) || collection.modes.find((item) => item.name === modeRef);
    if (!mode) throw new Error(`Mode "${modeRef}" not found in "${collection.name}". Modes: ${collection.modes.map((item) => `${item.name} (${item.modeId})`).join(", ")}`);
    variable.setValueForMode(mode.modeId, parseVariableValue(params.value, variable.resolvedType));
    return serializeVariable(variable);
  }
  async function deleteVariable(params) {
    const variable = await getVariable(String(params.variableId || params.variableName || ""));
    const result = serializeVariable(variable);
    variable.remove();
    return { deleted: true, variable: result };
  }
  async function navigateToPage(params) {
    const page = findPage(params);
    await setCurrentPage(page);
    return { id: page.id, name: page.name };
  }
  async function addPage(params) {
    const page = figma.createPage();
    page.name = String(params.name || "New Page");
    if (params.setCurrent !== false) await setCurrentPage(page);
    return { id: page.id, name: page.name };
  }
  async function deletePage(params) {
    const page = findPage(params);
    if (figma.root.children.length <= 1) throw new Error("Cannot delete the only page.");
    if (page.id === figma.currentPage.id) {
      const next = figma.root.children.find((candidate) => candidate.id !== page.id);
      if (next) await setCurrentPage(next);
    }
    const result = { id: page.id, name: page.name, deleted: true };
    page.remove();
    return result;
  }
  async function renamePage(params) {
    const page = findPage(params);
    page.name = String(params.newName || params.name || "");
    return { id: page.id, name: page.name };
  }
  async function groupNodes(params) {
    const nodes = await requireSceneNodes(getNodeIds(params));
    if (nodes.length < 2) throw new Error("At least two nodes are required.");
    const parent = params.parentId ? await getParentNode(params.parentId) : nodes[0].parent;
    const group = figma.group(nodes, parent);
    if (params.name) group.name = String(params.name);
    selectAndCommit([group], true);
    return serializeNode(group, 1, "compact");
  }
  async function ungroupNodes(params) {
    const nodes = await requireSceneNodes(getNodeIds(params));
    for (const node of nodes) if (node.type !== "GROUP") throw new Error(`Node ${node.id} is not a GROUP.`);
    const results = [];
    for (const node of nodes) {
      const children = figma.ungroup(node);
      results.push({ groupId: node.id, children: children.map((child) => ({ id: child.id, name: child.name, type: child.type })) });
    }
    figma.commitUndo();
    return { results };
  }
  async function createComponentSet(params) {
    const nodes = await requireSceneNodes(getNodeIds(params));
    if (nodes.length < 2) throw new Error("At least two component nodes are required.");
    if (typeof figma.combineAsVariants !== "function") throw new Error("This Figma runtime does not support combineAsVariants.");
    for (const node of nodes) {
      if (node.type !== "COMPONENT") throw new Error(`Node ${node.id} is ${node.type}, not COMPONENT.`);
    }
    const parent = nodes[0].parent;
    if (!parent || !("appendChild" in parent)) throw new Error("Component nodes must have a common parent.");
    for (const node of nodes) {
      if (node.parent !== parent) throw new Error("All component nodes must share the same parent.");
    }
    const componentSet = figma.combineAsVariants(nodes, parent);
    if (params.name) componentSet.name = String(params.name);
    selectAndCommit([componentSet], true);
    return serializeNode(componentSet, 1, "compact");
  }
  async function swapComponent(params) {
    const instance = await requireSceneNode(String(params.nodeId || params.instanceId || getNodeIds(params)[0]));
    if (instance.type !== "INSTANCE") throw new Error("nodeId must point to an INSTANCE.");
    const component = await requireSceneNode(String(params.componentId));
    if (component.type !== "COMPONENT" && component.type !== "COMPONENT_SET") throw new Error("componentId must point to a component.");
    instance.swapComponent(component.type === "COMPONENT_SET" ? component.defaultVariant : component);
    selectAndCommit([instance]);
    return serializeNode(instance, 1, "compact");
  }
  async function detachInstance(params) {
    const instance = await requireSceneNode(String(params.nodeId || params.instanceId || getNodeIds(params)[0]));
    if (instance.type !== "INSTANCE") throw new Error("nodeId must point to an INSTANCE.");
    const node = instance.detachInstance();
    selectAndCommit([node], true);
    return serializeNode(node, 1, "compact");
  }
  async function setReactions(params) {
    const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
    if (!("reactions" in node)) throw new Error("Node does not support prototype reactions.");
    if (!Array.isArray(params.reactions)) throw new Error("reactions is required; use figma_remove_reactions to remove them.");
    await node.setReactionsAsync(params.reactions);
    selectAndCommit([node]);
    return { nodeId: node.id, reactions: node.reactions };
  }
  async function removeReactions(params) {
    const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
    if (!("reactions" in node)) throw new Error("Node does not support prototype reactions.");
    await node.setReactionsAsync([]);
    selectAndCommit([node]);
    return { nodeId: node.id, reactions: [] };
  }
  async function getScreenshot(params) {
    const nodeIds = getNodeIds(params);
    const found = nodeIds.length > 0 ? await readEach(nodeIds, requireSceneNode) : figma.currentPage.selection.length > 0 ? [...figma.currentPage.selection] : [figma.currentPage];
    const format = String(params.format || "PNG").toUpperCase();
    const scale = Number(params.scale || 1);
    const missing = (item) => !("id" in item);
    const exported = await exportNodes(found.filter((item) => !missing(item)), format, scale, bytesToBase64);
    return { exports: found.map((item) => missing(item) ? __spreadProps(__spreadValues({}, item), { format }) : exported.shift()) };
  }
  async function exportFramesToPdf(params) {
    return getScreenshot(__spreadProps(__spreadValues({}, params), { format: "PDF" }));
  }
  async function generateDiagram(params) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l;
    const parent = await getParentNode(params.parentId);
    const specs = Array.isArray(params.nodes) ? params.nodes : [];
    const edges = Array.isArray(params.edges) ? params.edges : [];
    if (specs.length === 0) throw new Error("nodes must be a non-empty array.");
    const ids = new Set(specs.map((spec) => String(spec.id || "")));
    if (ids.has("")) throw new Error("Each diagram node requires an id.");
    for (const edge of edges) {
      if (!ids.has(String(edge.from)) || !ids.has(String(edge.to))) throw new Error(`Diagram edge references an unknown node: ${String(edge.from)} -> ${String(edge.to)}`);
    }
    const maxX = Math.max(...specs.map((item) => {
      var _a2, _b2;
      return Number((_a2 = item.x) != null ? _a2 : 0) + Number((_b2 = item.width) != null ? _b2 : 180);
    }));
    const maxY = Math.max(...specs.map((item) => {
      var _a2, _b2;
      return Number((_a2 = item.y) != null ? _a2 : 0) + Number((_b2 = item.height) != null ? _b2 : 72);
    }));
    const frame = figma.createFrame();
    frame.name = String(params.name || "Diagram");
    frame.x = Number((_a = params.x) != null ? _a : 0);
    frame.y = Number((_b = params.y) != null ? _b : 0);
    frame.resize(Number((_c = params.width) != null ? _c : Math.max(640, maxX + 80)), Number((_d = params.height) != null ? _d : Math.max(360, maxY + 80)));
    frame.fills = [makeSolidPaint(String(params.backgroundColor || "#FFFFFF"))];
    parent.appendChild(frame);
    const createdNodes = [frame];
    const nodeMap = {};
    for (const spec of specs) {
      const id = String(spec.id || "");
      const label = String(spec.label || id);
      const width = Number((_e = spec.width) != null ? _e : 180);
      const height = Number((_f = spec.height) != null ? _f : 72);
      const box = figma.createFrame();
      box.name = `Node: ${label}`;
      box.x = Number((_g = spec.x) != null ? _g : 0);
      box.y = Number((_h = spec.y) != null ? _h : 0);
      box.resize(width, height);
      box.fills = [makeSolidPaint(String(spec.fillColor || "#F8FAFC"))];
      box.strokes = [makeSolidPaint(String(spec.strokeColor || "#CBD5E1"))];
      box.strokeWeight = Number((_i = spec.strokeWeight) != null ? _i : 1);
      box.cornerRadius = Number((_j = spec.cornerRadius) != null ? _j : 8);
      frame.appendChild(box);
      const text = await makeTextNode({
        text: label,
        name: `Label: ${label}`,
        x: 12,
        y: Math.max(8, height / 2 - 10),
        width: Math.max(1, width - 24),
        fontSize: Number((_k = spec.fontSize) != null ? _k : 14),
        fillColor: String(spec.textColor || "#0F172A")
      });
      box.appendChild(text);
      nodeMap[id] = { boxId: box.id, labelId: text.id, x: box.x, y: box.y, width, height };
      createdNodes.push(box);
    }
    const edgeResults = [];
    for (const edge of edges) {
      const from = nodeMap[String(edge.from || "")];
      const to = nodeMap[String(edge.to || "")];
      const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
      const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
      const line = figma.createLine();
      line.name = `Edge: ${String(edge.from)} -> ${String(edge.to)}`;
      line.x = start.x;
      line.y = start.y;
      line.resize(Math.max(1, distance(start, end)), 0);
      line.rotation = -Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI;
      line.strokes = [makeSolidPaint(String(edge.color || "#64748B"))];
      line.strokeWeight = Number((_l = edge.strokeWeight) != null ? _l : 2);
      frame.appendChild(line);
      const result = { from: edge.from, to: edge.to, lineId: line.id };
      if (edge.label) {
        const label = await makeTextNode({
          text: String(edge.label),
          name: `Edge Label: ${String(edge.label)}`,
          x: (start.x + end.x) / 2 + 8,
          y: (start.y + end.y) / 2 - 10,
          fontSize: 12,
          fillColor: "#475569"
        });
        frame.appendChild(label);
        result.labelId = label.id;
      }
      edgeResults.push(result);
    }
    selectAndCommit([frame], true);
    return { frame: await serializeNode(frame, 1, "compact"), nodeMap, edges: edgeResults };
  }
  async function generateScreen(params) {
    var _a, _b, _c, _d, _e, _f;
    const elements = Array.isArray(params.elements) ? params.elements : [];
    if (elements.length === 0) throw new Error("elements must be a non-empty array.");
    let screen;
    if (params.screenKey && params.parentId) {
      const existing = await requireSceneNode(String(params.parentId));
      if (!("appendChild" in existing) || typeof existing.resize !== "function") throw new Error("screenKey must resolve to a frame-like node.");
      screen = existing;
      if (params.name) screen.name = String(params.name);
      if (params.width != null || params.height != null) screen.resize(Number((_a = params.width) != null ? _a : screen.width), Number((_b = params.height) != null ? _b : screen.height));
      if (params.backgroundColor) screen.fills = [makeSolidPaint(String(params.backgroundColor))];
    } else {
      const parent = await getParentNode(params.parentId);
      screen = figma.createFrame();
      screen.name = String(params.name || "Generated Screen");
      screen.x = Number((_c = params.x) != null ? _c : 0);
      screen.y = Number((_d = params.y) != null ? _d : 0);
      screen.resize(Number((_e = params.width) != null ? _e : 1440), Number((_f = params.height) != null ? _f : 1024));
      screen.fills = [makeSolidPaint(String(params.backgroundColor || "#FFFFFF"))];
      parent.appendChild(screen);
    }
    const created = [];
    for (const element of elements) {
      const node = await createGeneratedElement(screen, element);
      created.push({
        key: element.key ? String(element.key) : element.id ? String(element.id) : void 0,
        id: node.id,
        name: node.name,
        type: node.type
      });
    }
    selectAndCommit([screen], true);
    return { screen: await serializeNode(screen, 1, "compact"), created };
  }
  async function requireNode(nodeId) {
    const id = normalizeNodeId(nodeId);
    let node;
    setActivity({ stage: "reading node (Figma loads its page if needed)", nodeId: id });
    try {
      node = await withLoadRetry(() => figma.getNodeByIdAsync(id), {
        onRetry: (attempt) => setActivity({ stage: "reading node (page load retry)", nodeId: id, attempt: attempt + 1 })
      });
    } catch (error) {
      if (!(error instanceof FigmaLoadTimeoutError)) throw error;
      recordLoadFailure({ nodeId: id, attempts: error.attempts, elapsedMs: error.elapsedMs, error: error.original });
      throw new FigmaLoadTimeoutError(loadTimeoutMessage({ nodeId: id }, error.attempts, error.elapsedMs, error.offline), error.attempts, error.elapsedMs, error.original);
    }
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    if (node.type === "PAGE") await ensurePageLoaded(node);
    return node;
  }
  async function requireSceneNode(nodeId) {
    const node = await requireNode(nodeId);
    if (!("remove" in node)) throw new Error(`Node ${nodeId} is not a scene node.`);
    return node;
  }
  async function requireSceneNodes(nodeIds) {
    if (nodeIds.length === 0) throw new Error("nodeId or nodeIds is required.");
    return Promise.all(nodeIds.map(requireSceneNode));
  }
  function getNodeIds(params) {
    const ids = Array.isArray(params.nodeIds) ? params.nodeIds.map((id) => normalizeNodeId(String(id))) : [];
    if (typeof params.nodeId === "string" && params.nodeId) ids.unshift(normalizeNodeId(params.nodeId));
    return Array.from(new Set(ids));
  }
  async function runSearch(params, command, visit) {
    var _a;
    const nodeIds = getNodeIds(params);
    const pageIds = Array.isArray(params.pageIds) ? Array.from(new Set(params.pageIds.map((id) => normalizeNodeId(String(id))))) : null;
    if (nodeIds.length > 0) {
      if (pageIds) throw new Error("Give nodeId/nodeIds or pageIds, not both.");
      const report = { truncated: false };
      const failures = [];
      for (const nodeId of nodeIds) {
        let root;
        try {
          root = await requireNode(nodeId);
        } catch (error) {
          failures.push(error);
          report.errors = [...report.errors || [], { nodeId, error: errorText(error) }];
          report.truncated = true;
          report.reason = "nodeError";
          continue;
        }
        if (visitOutcome(await visit(root)).more) {
          report.truncated = true;
          report.reason = "limit";
          break;
        }
      }
      if (failures.length === nodeIds.length) throw joinErrors(failures);
      return report;
    }
    if (params.scope === "document" || pageIds) {
      const pages = figma.root.children.filter((page) => !pageIds || pageIds.includes(page.id));
      if (pageIds && pages.length === 0) throw new Error(`None of pageIds were found: ${pageIds.join(", ")}`);
      const timeBudgetMs = params.timeBudgetMs == null ? void 0 : clamp(Number(params.timeBudgetMs), 1e3, 6e5);
      const report = await searchPages(pages, (page) => visit(page), { timeBudgetMs, command });
      for (const id of pageIds || []) {
        if (pages.some((page) => page.id === id)) continue;
        report.skippedPages.push({ id, reason: "page not found" });
        report.truncated = true;
        report.reason = (_a = report.reason) != null ? _a : "pageNotFound";
      }
      return report;
    }
    markPageLoaded(figma.currentPage.id);
    const { more } = visitOutcome(await visit(figma.currentPage));
    const searched = { scope: "page", id: figma.currentPage.id, name: figma.currentPage.name };
    return more ? { searched, truncated: true, reason: "limit" } : { searched, truncated: false };
  }
  function pageOf(node) {
    for (let current = node; current; current = current.parent) if (current.type === "PAGE") return current;
    return void 0;
  }
  var NODE_TYPES = /* @__PURE__ */ new Set([
    "BOOLEAN_OPERATION",
    "CODE_BLOCK",
    "COMPONENT",
    "COMPONENT_SET",
    "CONNECTOR",
    "ELLIPSE",
    "EMBED",
    "FRAME",
    "GROUP",
    "HIGHLIGHT",
    "INSTANCE",
    "INTERACTIVE_SLIDE_ELEMENT",
    "LINE",
    "LINK_UNFURL",
    "MEDIA",
    "POLYGON",
    "RECTANGLE",
    "SECTION",
    "SHAPE_WITH_TEXT",
    "SLICE",
    "SLIDE",
    "SLIDE_GRID",
    "SLIDE_ROW",
    "SLOT",
    "STAMP",
    "STAR",
    "STICKY",
    "TABLE",
    "TABLE_CELL",
    "TEXT",
    "TEXT_PATH",
    "TRANSFORM_GROUP",
    "VECTOR",
    "WASHI_TAPE",
    "WIDGET"
  ]);
  function nodeTypes(value) {
    if (!Array.isArray(value) || value.length === 0) return null;
    const types = value.map((type) => String(type).trim().toUpperCase());
    const unknown = types.filter((type) => !NODE_TYPES.has(type));
    if (unknown.length > 0) throw new Error(`Unknown node type: ${unknown.join(", ")}. Known types: ${Array.from(NODE_TYPES).join(", ")}.`);
    return new Set(types);
  }
  async function getParentNode(parentId) {
    if (!parentId) return figma.currentPage;
    const parent = await requireNode(String(parentId));
    if (!("appendChild" in parent)) throw new Error(`Node ${String(parentId)} cannot contain children.`);
    return parent;
  }
  async function getNodesFromParamsOrSelection(params) {
    const nodeIds = getNodeIds(params);
    if (nodeIds.length > 0) return requireSceneNodes(nodeIds);
    return [...figma.currentPage.selection];
  }
  async function getNodesForMeasurement(params) {
    const nodeIds = getNodeIds(params);
    if (nodeIds.length === 0) {
      if (figma.currentPage.selection.length === 0) throw new Error("Nothing is selected in Figma; pass nodeId or nodeIds.");
      return [...figma.currentPage.selection];
    }
    const nodes = await requireSceneNodes(nodeIds);
    if (!Array.isArray(params.nodeIds) && "children" in nodes[0]) return [...nodes[0].children];
    return nodes;
  }
  function requireBounds(node) {
    const bounds = getAbsoluteBounds(node);
    if (!bounds) throw new Error(`Node ${node.id} does not have measurable bounds.`);
    return bounds;
  }
  function getBoundsUnion(nodes) {
    if (nodes.length === 0) return void 0;
    const bounds = nodes.map(requireBounds);
    const minX = Math.min(...bounds.map((box) => box.x));
    const minY = Math.min(...bounds.map((box) => box.y));
    const maxX = Math.max(...bounds.map((box) => box.x + box.width));
    const maxY = Math.max(...bounds.map((box) => box.y + box.height));
    return { x: round(minX), y: round(minY), width: round(maxX - minX), height: round(maxY - minY) };
  }
  function distance(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }
  async function makeTextNode(params) {
    var _a, _b, _c;
    const fontName = await loadRequestedFont(params);
    const text = figma.createText();
    text.fontName = fontName;
    text.fontSize = Number((_a = params.fontSize) != null ? _a : 16);
    text.characters = String(params.text || "");
    text.name = String(params.name || params.text || "Text");
    text.x = Number((_b = params.x) != null ? _b : 0);
    text.y = Number((_c = params.y) != null ? _c : 0);
    if (params.width != null) text.resize(Number(params.width), text.height);
    if (params.textAlignHorizontal) text.textAlignHorizontal = String(params.textAlignHorizontal);
    if (params.textAlignVertical) text.textAlignVertical = String(params.textAlignVertical);
    text.fills = [makeSolidPaint(String(params.fillColor || params.color || "#111827"))];
    return text;
  }
  async function createGeneratedElement(parent, spec) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i;
    const type = String(spec.type || "frame");
    const name = String(spec.name || spec.label || spec.text || type);
    const x = Number((_a = spec.x) != null ? _a : 0);
    const y = Number((_b = spec.y) != null ? _b : 0);
    const width = Number((_c = spec.width) != null ? _c : type === "text" ? 240 : 320);
    const height = Number((_d = spec.height) != null ? _d : type === "text" ? 32 : 120);
    if (type === "text") {
      const text = await makeTextNode(__spreadProps(__spreadValues({}, spec), {
        name,
        text: spec.text || spec.label || name,
        x,
        y,
        width,
        fillColor: spec.fillColor || spec.textColor || "#111827"
      }));
      parent.appendChild(text);
      return text;
    }
    if (type === "rectangle" || type === "imagePlaceholder") {
      const rect = figma.createRectangle();
      rect.name = name;
      rect.x = x;
      rect.y = y;
      rect.resize(width, height);
      rect.fills = [makeSolidPaint(String(spec.fillColor || (type === "imagePlaceholder" ? "#E5E7EB" : "#18A0FB")))];
      if (spec.cornerRadius != null) rect.cornerRadius = Number(spec.cornerRadius);
      parent.appendChild(rect);
      if (type === "imagePlaceholder" && spec.label !== false) {
        const label = await makeTextNode({
          text: String(spec.text || "Image"),
          name: `${name} Label`,
          x: x + 16,
          y: y + height / 2 - 10,
          width: Math.max(1, width - 32),
          fontSize: 14,
          fillColor: "#64748B",
          textAlignHorizontal: "CENTER"
        });
        parent.appendChild(label);
      }
      return rect;
    }
    if (type === "ellipse") {
      const ellipse = figma.createEllipse();
      ellipse.name = name;
      ellipse.x = x;
      ellipse.y = y;
      ellipse.resize(width, height);
      ellipse.fills = [makeSolidPaint(String(spec.fillColor || "#18A0FB"))];
      parent.appendChild(ellipse);
      return ellipse;
    }
    const frame = figma.createFrame();
    frame.name = name;
    frame.x = x;
    frame.y = y;
    frame.resize(width, height);
    frame.cornerRadius = Number((_e = spec.cornerRadius) != null ? _e : type === "button" || type === "input" || type === "card" ? 8 : 0);
    frame.fills = [makeSolidPaint(String(spec.fillColor || defaultGeneratedFill(type)))];
    if (type === "input" || type === "card" || spec.strokeColor) {
      frame.strokes = [makeSolidPaint(String(spec.strokeColor || (type === "card" ? "#E5E7EB" : "#CBD5E1")))];
      frame.strokeWeight = Number((_f = spec.strokeWeight) != null ? _f : 1);
    }
    if (spec.key || spec.id) frame.setPluginData("generatedKey", String(spec.key || spec.id));
    parent.appendChild(frame);
    if (type === "button") {
      const label = await makeTextNode({
        text: String(spec.text || spec.label || name),
        name: `${name} Label`,
        x: 16,
        y: height / 2 - Number((_g = spec.fontSize) != null ? _g : 14) / 2,
        width: Math.max(1, width - 32),
        fontSize: Number((_h = spec.fontSize) != null ? _h : 14),
        fillColor: String(spec.textColor || "#FFFFFF"),
        textAlignHorizontal: "CENTER"
      });
      frame.appendChild(label);
    } else if (type === "input") {
      const placeholder = await makeTextNode({
        text: String(spec.placeholder || spec.text || "Placeholder"),
        name: `${name} Placeholder`,
        x: 14,
        y: height / 2 - 8,
        width: Math.max(1, width - 28),
        fontSize: Number((_i = spec.fontSize) != null ? _i : 14),
        fillColor: String(spec.textColor || "#64748B")
      });
      frame.appendChild(placeholder);
    }
    if (Array.isArray(spec.children)) {
      for (const child of spec.children) await createGeneratedElement(frame, child);
    }
    return frame;
  }
  function defaultGeneratedFill(type) {
    if (type === "button") return "#111827";
    if (type === "input" || type === "card" || type === "frame") return "#FFFFFF";
    return "#F8FAFC";
  }
  function normalizeNodeId(nodeId) {
    return nodeId.includes(":") ? nodeId : nodeId.replace(/-/g, ":");
  }
  function makeSolidPaint(colorInput, opacity) {
    const { r, g, b, a } = hexToRgba(colorInput);
    const finalOpacity = opacity == null ? a : opacity;
    return __spreadValues({ type: "SOLID", color: { r, g, b } }, finalOpacity !== 1 ? { opacity: finalOpacity } : {});
  }
  function hexToRgba(hex) {
    const digits = hex.trim().replace(/^#/, "");
    if (!/^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(digits)) throw new Error(`Invalid color "${hex}". Use #rgb, #rgba, #rrggbb or #rrggbbaa.`);
    const full = digits.length <= 4 ? digits.split("").map((char) => char + char).join("") : digits;
    const channel = (index) => Number.parseInt(full.slice(index * 2, index * 2 + 2), 16) / 255;
    return { r: channel(0), g: channel(1), b: channel(2), a: full.length === 8 ? channel(3) : 1 };
  }
  var AUTO_LAYOUT_FIELDS = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "itemSpacing", "primaryAxisAlignItems", "counterAxisAlignItems"];
  function checkAutoLayout(params, current) {
    if (String(params.layoutMode || current) !== "NONE") return;
    const unused = AUTO_LAYOUT_FIELDS.filter((key) => params[key] != null);
    if (unused.length > 0) throw new Error(`${unused.join(", ")} need auto layout: give layoutMode HORIZONTAL or VERTICAL.`);
  }
  function applyAutoLayout(frame, params) {
    if (params.layoutMode) frame.layoutMode = params.layoutMode;
    if (!frame.layoutMode || frame.layoutMode === "NONE") return;
    if (params.paddingTop != null) frame.paddingTop = Number(params.paddingTop);
    if (params.paddingRight != null) frame.paddingRight = Number(params.paddingRight);
    if (params.paddingBottom != null) frame.paddingBottom = Number(params.paddingBottom);
    if (params.paddingLeft != null) frame.paddingLeft = Number(params.paddingLeft);
    if (params.itemSpacing != null) frame.itemSpacing = Number(params.itemSpacing);
    if (params.primaryAxisAlignItems) frame.primaryAxisAlignItems = params.primaryAxisAlignItems;
    if (params.counterAxisAlignItems) frame.counterAxisAlignItems = params.counterAxisAlignItems;
    if (params.layoutWrap) frame.layoutWrap = params.layoutWrap;
  }
  async function loadExistingFonts(text) {
    const fonts = isMixed(text.fontName) && typeof text.getRangeAllFontNames === "function" ? text.getRangeAllFontNames(0, text.characters.length) : fontsOf(text);
    if (fonts.length === 0) throw new Error(`Could not read the fonts of text ${text.id}; it was not changed.`);
    for (const fontName of fonts) {
      try {
        await figma.loadFontAsync(fontName);
      } catch (e) {
        throw new Error(`Font "${fontName.family} ${fontName.style}" of text ${text.id} is not available, so the text was not changed. Install the font or change it in Figma first.`);
      }
    }
  }
  async function loadRequestedFont(params) {
    const fontName = { family: String(params.fontFamily || "Inter"), style: String(params.fontStyle || "Regular") };
    try {
      await figma.loadFontAsync(fontName);
    } catch (e) {
      throw new Error(`Font "${fontName.family} ${fontName.style}" is not available. figma_get_fonts with includeAvailable: true lists the fonts and their exact style names.`);
    }
    return fontName;
  }
  function serializeStyle(style) {
    const field = (name, ...defaults) => {
      const value = safe(() => style[name]);
      return value === void 0 || value === null || defaults.includes(value) ? void 0 : value;
    };
    return {
      id: style.id,
      key: style.key,
      name: style.name,
      type: style.type,
      description: style.description || void 0,
      paints: style.paints ? serializePaints(style.paints) : void 0,
      fontName: style.fontName || void 0,
      fontSize: style.fontSize || void 0,
      lineHeight: field("lineHeight"),
      letterSpacing: field("letterSpacing"),
      textCase: field("textCase", "ORIGINAL"),
      textDecoration: field("textDecoration", "NONE"),
      paragraphSpacing: field("paragraphSpacing", 0),
      paragraphIndent: field("paragraphIndent", 0),
      effects: style.effects || void 0,
      layoutGrids: style.layoutGrids || void 0
    };
  }
  function serializeVariableCollection(collection, addedModeId) {
    return {
      id: collection.id,
      key: collection.key,
      name: collection.name,
      defaultModeId: collection.defaultModeId,
      addedModeId,
      modes: collection.modes
    };
  }
  function serializeVariable(variable) {
    return {
      id: variable.id,
      key: variable.key,
      name: variable.name,
      resolvedType: variable.resolvedType,
      variableCollectionId: variable.variableCollectionId,
      valuesByMode: variable.valuesByMode
    };
  }
  async function getLocalStyles(kind) {
    const asyncName = `getLocal${kind}StylesAsync`;
    const syncName = `getLocal${kind}Styles`;
    const anyFigma = figma;
    if (typeof anyFigma[asyncName] === "function") return anyFigma[asyncName]();
    if (typeof anyFigma[syncName] === "function") return anyFigma[syncName]();
    return [];
  }
  async function findStyle(params, types) {
    const id = String(params.styleId || params.id || "");
    const name = String(params.styleName || params.name || "");
    const accepts = (style) => !types || types.includes(style.type);
    const styles = [
      ...await getLocalStyles("Paint"),
      ...await getLocalStyles("Text"),
      ...await getLocalStyles("Effect"),
      ...await getLocalStyles("Grid")
    ].filter(accepts);
    if (id) {
      const local = styles.find((style) => style.id === id || style.key === id);
      if (local) return local;
      const remote = await Promise.resolve(figma.getStyleByIdAsync(id)).catch(() => null);
      return remote && accepts(remote) ? remote : void 0;
    }
    const named = name ? styles.filter((style) => style.name === name) : [];
    if (named.length > 1) throw new Error(`${named.length} styles are named "${name}"; pass styleId: ${named.map((style) => `${style.id} (${style.type})`).join(", ")}`);
    return named[0];
  }
  function inferStyleType(style) {
    return String(style.type).toLowerCase();
  }
  function getVariablesApi() {
    return figma.variables;
  }
  function requireVariablesApi() {
    const api = getVariablesApi();
    if (!api) throw new Error("Variables API is not available in this Figma runtime.");
    return api;
  }
  async function callMaybeAsync(api, methodBase) {
    const asyncName = `${methodBase}Async`;
    if (typeof api[asyncName] === "function") return api[asyncName]();
    if (typeof api[methodBase] === "function") return api[methodBase]();
    return [];
  }
  async function getVariableCollection(idOrName) {
    const api = requireVariablesApi();
    const collections = await callMaybeAsync(api, "getLocalVariableCollections");
    const list = () => collections.map((item) => `${item.name} (${item.id})`).join(", ") || "none";
    if (!idOrName) {
      if (collections.length === 1) return collections[0];
      throw new Error(`Give collectionId or collectionName. Collections: ${list()}`);
    }
    const byId = collections.find((item) => item.id === idOrName);
    if (byId) return byId;
    const named = collections.filter((item) => item.name === idOrName);
    if (named.length === 0) throw new Error(`Variable collection not found: ${idOrName}. Collections: ${list()}`);
    if (named.length > 1) throw new Error(`${named.length} collections are named "${idOrName}"; pass collectionId: ${named.map((item) => item.id).join(", ")}`);
    return named[0];
  }
  async function getVariable(idOrName, collectionId) {
    const api = requireVariablesApi();
    if (!idOrName) throw new Error("variableId or variableName is required.");
    const inCollection = (item) => !collectionId || item.variableCollectionId === collectionId;
    const variables = await callMaybeAsync(api, "getLocalVariables");
    const byId = variables.find((item) => item.id === idOrName) || (idOrName.startsWith("VariableID:") && typeof api.getVariableByIdAsync === "function" ? await api.getVariableByIdAsync(idOrName) : null);
    if (byId) {
      if (!inCollection(byId)) throw new Error(`Variable ${idOrName} is not in the given collection.`);
      return byId;
    }
    const named = variables.filter((item) => item.name === idOrName && inCollection(item));
    if (named.length === 0) throw new Error(`Variable not found: ${idOrName}`);
    if (named.length > 1) throw new Error(`${named.length} variables are named "${idOrName}"; pass variableId: ${named.map((item) => item.id).join(", ")}`);
    return named[0];
  }
  function parseVariableValue(value, type) {
    if (type === "COLOR" && typeof value === "string") {
      const { r, g, b, a } = hexToRgba(value);
      return { r, g, b, a };
    }
    if (type === "FLOAT" && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
    if (type === "BOOLEAN" && (value === "true" || value === "false")) return value === "true";
    return value;
  }
  function parseEffects(value) {
    if (!Array.isArray(value)) return [];
    return value.map((effect) => {
      var _a, _b, _c;
      const out = __spreadValues({ visible: true }, effect);
      if (typeof out.color === "string") out.color = hexToRgbaPaint(out.color);
      if (out.type === "DROP_SHADOW" || out.type === "INNER_SHADOW") {
        out.offset = (_a = out.offset) != null ? _a : { x: 0, y: 0 };
        out.radius = (_b = out.radius) != null ? _b : 0;
        out.blendMode = (_c = out.blendMode) != null ? _c : "NORMAL";
      }
      return out;
    });
  }
  function parseLayoutGrid(params) {
    const pattern = String(params.pattern || "COLUMNS");
    const grid = {
      pattern,
      visible: params.visible !== false,
      color: hexToRgbaPaint(String(params.color || "#FF000033"))
    };
    const sectionSize = Number(params.sectionSize || 8);
    if (pattern === "GRID") return __spreadProps(__spreadValues({}, grid), { sectionSize });
    const alignment = String(params.alignment || "MIN");
    grid.alignment = alignment;
    grid.gutterSize = Number(params.gutterSize || 0);
    grid.count = Number(params.count || 5);
    if (alignment !== "STRETCH") grid.sectionSize = sectionSize;
    if (alignment !== "CENTER") grid.offset = Number(params.offset || 0);
    return grid;
  }
  function hexToRgbaPaint(color) {
    const { r, g, b, a } = hexToRgba(color);
    return { r, g, b, a };
  }
  function findPage(params) {
    const pages = figma.root.children;
    if (params.pageId) {
      const pageId = normalizeNodeId(String(params.pageId));
      const page = pages.find((candidate) => candidate.id === pageId);
      if (!page) throw new Error(`Page not found: ${pageId}`);
      return page;
    }
    const pageName2 = String(params.pageName || params.name || "");
    if (!pageName2) throw new Error("pageId or pageName is required.");
    const named = pages.filter((candidate) => candidate.name === pageName2);
    if (named.length === 0) throw new Error(`Page not found: ${pageName2}`);
    if (named.length > 1) throw new Error(`${named.length} pages are named "${pageName2}"; pass pageId: ${named.map((page) => page.id).join(", ")}`);
    return named[0];
  }
  async function setCurrentPage(page) {
    if (typeof figma.setCurrentPageAsync === "function") await figma.setCurrentPageAsync(page);
    else figma.currentPage = page;
  }
  async function mutateNodes(params, type, mutate, select = true) {
    const nodes = await requireSceneNodes(getNodeIds(params));
    const results = [];
    for (const node of nodes) {
      try {
        results.push(__spreadValues({ nodeId: node.id, nodeName: node.name, ok: true }, mutate(node)));
      } catch (error) {
        results.push({ nodeId: node.id, nodeName: node.name, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const failures = results.filter((result) => !result.ok);
    if (failures.length === nodes.length) throw new Error(`${type} changed nothing. ${failures.map((item) => `${item.nodeId}: ${item.error}`).join(" | ")}`);
    if (select) selectAndCommit(nodes);
    else figma.commitUndo();
    return __spreadProps(__spreadValues({ type, count: results.length - failures.length }, failures.length > 0 ? { failed: failures.length } : {}), { results });
  }
  function requireOneOf(params, keys) {
    if (keys.every((key) => params[key] == null)) throw new Error(`${keys.join(" or ")} is required.`);
  }
  function requireMixin(node, property, label) {
    if (!(property in node)) throw new Error(`Node does not support ${label}.`);
  }
  function setNodePositionAndSize(node, params, defaultWidth, defaultHeight) {
    var _a, _b, _c, _d;
    node.x = Number((_a = params.x) != null ? _a : 0);
    node.y = Number((_b = params.y) != null ? _b : 0);
    if (typeof node.resize === "function") node.resize(Number((_c = params.width) != null ? _c : defaultWidth), Number((_d = params.height) != null ? _d : defaultHeight));
  }
  function selectAndCommit(nodes, zoom = false) {
    const here = nodes.filter((node) => {
      var _a;
      return ((_a = pageOf(node)) == null ? void 0 : _a.id) === figma.currentPage.id;
    });
    if (here.length > 0) {
      try {
        figma.currentPage.selection = here;
        if (zoom) figma.viewport.scrollAndZoomIntoView(here);
      } catch (error) {
        console.warn("[open-figma-mcp] could not select the changed nodes:", error);
      }
    }
    figma.commitUndo();
  }
  async function walk(node, visitor) {
    await visitor(node);
    if ("children" in node) {
      for (const child of node.children) await walk(child, visitor);
    }
  }
  function parseDetail(value) {
    return value === "minimal" || value === "compact" || value === "full" ? value : "compact";
  }
  function clamp(value, min, max) {
    if (Number.isNaN(value)) return min;
    return Math.max(min, Math.min(max, value));
  }
  function numberOrUndefined(value) {
    return value == null ? void 0 : Number(value);
  }
  function base64ToBytes(base64) {
    const clean = base64.includes(",") ? base64.split(",").pop() || "" : base64;
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }
  function bytesToBase64(bytes) {
    let binary = "";
    const chunkSize = 8192;
    for (let index = 0; index < bytes.length; index += chunkSize) {
      binary += String.fromCharCode(...bytes.slice(index, index + chunkSize));
    }
    return btoa(binary);
  }
})();
