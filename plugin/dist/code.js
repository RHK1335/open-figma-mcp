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
    if (withRefs && ctx.detail !== "minimal") {
      const refs = await buildRefs(usage, ctx);
      if (refs) out.refs = refs;
    }
    return out;
  }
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
    if (Array.isArray(fills) && fills.length > 0) styles.fills = serializePaints(fills, ctx.detail);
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
      itemSpacing: safe(() => n.itemSpacing),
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
      if (detail === "full") {
        if (paint.filters) {
          const filters = Object.fromEntries(Object.entries(paint.filters).filter(([, value]) => typeof value === "number" && value !== 0));
          if (Object.keys(filters).length > 0) out.filters = filters;
        }
        if (paint.scaleMode === "CROP" && Array.isArray(paint.imageTransform)) out.imageTransform = paint.imageTransform;
      }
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
  var TEXT_SEGMENT_FIELDS = ["fontName", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textCase", "textDecoration", "fills", "textStyleId", "fillStyleId"];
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
      if (main) out.component = describeMainComponent(main);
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
    const names = await Promise.all(paints.map((paint) => {
      var _a;
      const alias = (_a = paint == null ? void 0 : paint.boundVariables) == null ? void 0 : _a.color;
      return isAlias(alias) ? resolveVariable(alias.id, ctx, usage) : Promise.resolve(null);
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
      try {
        return await fn();
      } catch (error) {
        if (!isFigmaLoadTimeout(error)) throw error;
        const elapsedMs = now() - start;
        if (attempt >= attempts || elapsedMs >= budgetMs) {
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
  function loadTimeoutMessage(target, attempts, elapsedMs) {
    var _a;
    const page = target.pageId ? `page "${(_a = target.pageName) != null ? _a : "?"}" (${target.pageId})` : "the page that holds this node";
    const what = target.nodeId ? `node ${target.nodeId}: Figma could not load ${page}` : `Figma could not load ${page}`;
    const seconds = Math.round(elapsedMs / 1e3);
    const tries = attempts === 1 ? "1 attempt" : `${attempts} attempts`;
    const fix = target.pageId ? `Open the page in Figma (or call figma_navigate_to_page with pageId ${target.pageId}), then retry.` : "Open the page in Figma, or call figma_load_page / figma_navigate_to_page with its pageId, then retry; pass pageId with the request when you know it.";
    return `Page load timed out for ${what}. Figma stops each page load after about 10 s and the page did not finish in ${tries} (${seconds} s). The plugin and the bridge are connected; this is not a network problem. The page is probably very large. ${fix}`;
  }
  async function ensurePageLoaded(page, options = {}) {
    var _a;
    const now = (_a = options.now) != null ? _a : Date.now;
    if (loadedPages.has(page.id) || typeof page.loadAsync !== "function") {
      return { id: page.id, name: page.name, alreadyLoaded: true, attempts: 0, elapsedMs: 0 };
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
        throw new FigmaLoadTimeoutError(loadTimeoutMessage({ pageId: page.id, pageName: page.name }, error.attempts, error.elapsedMs), error.attempts, error.elapsedMs, error.original);
      }
      throw error;
    }
    loadedPages.add(page.id);
    return { id: page.id, name: page.name, alreadyLoaded: false, attempts, elapsedMs: now() - start };
  }
  function nameMatches(node, query) {
    var _a;
    return !query || String((_a = node.name) != null ? _a : "").toLowerCase().includes(query);
  }
  function findMatches(root, match) {
    var _a;
    const { query, types } = match;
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
      const done = await visit(page);
      report.searchedPages.push({ id: page.id, name: page.name, ms: now() - pageStart });
      if (done) {
        const rest = pages.slice(index + 1);
        if (rest.length > 0) {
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
  figma.ui.onmessage = async (message) => {
    if (!message || !("id" in message)) {
      if ((message == null ? void 0 : message.type) === "resize-ui") {
        figma.ui.resize(Number(message.width || 280), Number(message.height || 156));
      }
      return;
    }
    const startedAt = Date.now();
    setActivity({ stage: "running", command: message.command, pageId: void 0, pageName: void 0, nodeId: void 0, attempt: void 0 });
    const heartbeat = setInterval(() => {
      figma.ui.postMessage({ type: "progress", requestId: message.id, command: message.command, elapsedMs: Date.now() - startedAt, activity: getActivity() });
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
      setActivity(null);
      postPluginStatus();
    }
  };
  var PROGRESS_INTERVAL_MS = 5e3;
  function describeError(error, command, elapsedMs) {
    const text = error instanceof Error ? error.message : String(error);
    if (error instanceof FigmaLoadTimeoutError || !isFigmaLoadTimeout(error)) return text;
    const activity2 = getActivity();
    const target = { pageId: activity2 == null ? void 0 : activity2.pageId, pageName: activity2 == null ? void 0 : activity2.pageName, nodeId: activity2 == null ? void 0 : activity2.nodeId };
    recordLoadFailure(__spreadProps(__spreadValues({ command }, target), { attempts: 1, elapsedMs, error: text }));
    return `${loadTimeoutMessage(target, 1, elapsedMs)} (while running ${command})`;
  }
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
  async function loadAllPagesForTraversal(command = "load_all_pages") {
    for (const page of figma.root.children) await ensurePageLoaded(page, { command });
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
        lastLoadFailure: getLastLoadFailure()
      }
    });
  }
  async function getDocument(params) {
    var _a;
    const depth = clamp(Number((_a = params.depth) != null ? _a : 2), 0, 6);
    const detail = parseDetail(params.detail);
    if (depth > 0) await loadAllPagesForTraversal("get_document");
    const ctx = createContext(detail);
    return {
      fileName: figma.root.name,
      pages: await Promise.all(figma.root.children.map((page) => serializeTree(page, depth, ctx)))
    };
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
    const nodes = await requireSceneNodes(getNodeIds(params));
    const ctx = createContext(parseDetail(params.detail));
    return Promise.all(nodes.map((node) => {
      var _a;
      return serializeTree(node, Number((_a = params.depth) != null ? _a : 1), ctx);
    }));
  }
  async function getDesignContext(params) {
    var _a;
    const depth = clamp(Number((_a = params.depth) != null ? _a : 2), 0, 6);
    const ctx = createContext(parseDetail(params.detail));
    if (!(typeof params.nodeId === "string" && params.nodeId) && Array.isArray(params.nodeIds) && params.nodeIds.length > 0) {
      const nodes = await Promise.all(getNodeIds(params).map(requireNode));
      return Promise.all(nodes.map((node) => serializeTree(node, depth, ctx)));
    }
    const root = typeof params.nodeId === "string" && params.nodeId ? await requireNode(params.nodeId) : figma.currentPage.selection[0] || figma.currentPage;
    return serializeTree(root, depth, ctx);
  }
  async function searchNodes(params) {
    var _a;
    const query = String(params.query || "").toLowerCase();
    const limit = clamp(Number((_a = params.limit) != null ? _a : 50), 1, 500);
    const types = typeSet(params.types);
    const results = [];
    const ctx = createContext("compact");
    const report = await runSearch(params, "search_nodes", async (root) => {
      for (const node of findMatches(root, { query, types })) {
        if (results.length >= limit) break;
        results.push(await serializeTree(node, 0, ctx, false));
      }
      return results.length >= limit;
    });
    return __spreadValues({ query, count: results.length, results }, report);
  }
  async function scanTextNodes(params) {
    var _a;
    const limit = clamp(Number((_a = params.limit) != null ? _a : 500), 1, 2e3);
    const results = [];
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
    const report = await runSearch(params, "scan_text_nodes", async (root) => {
      for (const node of findMatches(root, { types: /* @__PURE__ */ new Set(["TEXT"]) })) {
        if (results.length >= limit) break;
        await addText(node);
      }
      return results.length >= limit;
    });
    return __spreadValues({ count: results.length, results }, report);
    async function addText(text) {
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
      results.push(entry);
    }
  }
  async function scanNodesByTypes(params) {
    var _a;
    const types = new Set((Array.isArray(params.types) ? params.types : []).map(String));
    if (types.size === 0) throw new Error("types must be a non-empty array.");
    const limit = clamp(Number((_a = params.limit) != null ? _a : 500), 1, 2e3);
    const results = [];
    const ctx = createContext("compact");
    const report = await runSearch(params, "scan_nodes_by_types", async (root) => {
      for (const node of findMatches(root, { types })) {
        if (results.length >= limit) break;
        results.push(await serializeTree(node, 0, ctx, false));
      }
      return results.length >= limit;
    });
    return __spreadValues({ types: Array.from(types), count: results.length, results }, report);
  }
  async function getReactions(params) {
    const node = await requireNode(String(params.nodeId));
    return {
      nodeId: node.id,
      nodeName: node.name,
      reactions: "reactions" in node ? node.reactions || [] : []
    };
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
    const report = await runSearch(params, "get_fonts", (root) => {
      for (const node of findMatches(root, { types: /* @__PURE__ */ new Set(["TEXT"]) })) {
        const fontName = node.fontName;
        if (!isMixed(fontName)) used.set(`${fontName.family}::${fontName.style}`, fontName);
      }
      return false;
    });
    let available;
    const listFonts = figma.listAvailableFontsAsync;
    if (typeof listFonts === "function" && params.includeAvailable === true) {
      available = await listFonts.call(figma);
    }
    return __spreadValues({ used: Array.from(used.values()), available }, report);
  }
  async function getStyles() {
    const paint = await getLocalStyles("Paint");
    const text = await getLocalStyles("Text");
    const effect = await getLocalStyles("Effect");
    const grid = await getLocalStyles("Grid");
    return {
      paintStyles: paint.map(serializeStyle),
      textStyles: text.map(serializeStyle),
      effectStyles: effect.map(serializeStyle),
      gridStyles: grid.map(serializeStyle)
    };
  }
  async function getVariableDefs(params = {}) {
    const api = getVariablesApi();
    if (!api) return { collections: [], variables: [], warning: "Variables API is not available in this Figma runtime." };
    if (typeof params.nodeId === "string" && params.nodeId) return getUsedVariableDefs(await requireNode(params.nodeId));
    const collections = await callMaybeAsync(api, "getLocalVariableCollections");
    const variables = await callMaybeAsync(api, "getLocalVariables");
    return {
      collections: (collections || []).map(serializeVariableCollection),
      variables: (variables || []).map(serializeVariable)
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
      const entry = __spreadValues({}, serializeVariable(variable));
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
    for (const page of figma.root.children) {
      await ensurePageLoaded(page, { command: "get_local_components" });
      nodes.push(...findMatches(page, { types }));
    }
    const components = [];
    for (const node of nodes) {
      if (node.type === "COMPONENT" && ((_a = node.parent) == null ? void 0 : _a.type) === "COMPONENT_SET") continue;
      components.push(await summarizeComponent(node));
    }
    return { components };
  }
  async function getAnnotations(params) {
    const annotations = [];
    const annotationKeys = (node) => (typeof node.getPluginDataKeys === "function" ? node.getPluginDataKeys() : []).filter((key) => key.toLowerCase().includes("annotation"));
    const report = await runSearch(params, "get_annotations", (root) => {
      const anyRoot = root;
      const nodes = typeof anyRoot.findAll === "function" ? anyRoot.findAll((node) => annotationKeys(node).length > 0) : [];
      if (root.type !== "PAGE" && annotationKeys(anyRoot).length > 0) nodes.unshift(anyRoot);
      for (const node of nodes) {
        const keys = annotationKeys(node);
        annotations.push({
          nodeId: node.id,
          nodeName: node.name,
          annotations: Object.fromEntries(keys.map((key) => [key, node.getPluginData(key)]))
        });
      }
      return false;
    });
    return __spreadValues({ annotations }, report);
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
      styles,
      variables,
      fonts
    };
  }
  async function searchDesignSystem(params) {
    var _a;
    const query = String(params.query || "").toLowerCase();
    const limit = clamp(Number((_a = params.limit) != null ? _a : 50), 1, 500);
    const types = Array.isArray(params.types) ? new Set(params.types.map(String)) : null;
    const libraries = await getLibraries({ includeAvailableFonts: params.includeAvailableFonts === true });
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
    let total = 0;
    const add = (type, item) => {
      if (total >= limit) return;
      if (types && !types.has(type)) return;
      const name = String(item.name || item.family || "");
      if (query && !name.toLowerCase().includes(query)) return;
      results[type].push(__spreadValues({ type }, item));
      total += 1;
    };
    for (const component of libraries.components) add("component", component);
    const styles = libraries.styles;
    for (const style of styles.paintStyles || []) add("paintStyle", style);
    for (const style of styles.textStyles || []) add("textStyle", style);
    for (const style of styles.effectStyles || []) add("effectStyle", style);
    for (const style of styles.gridStyles || []) add("gridStyle", style);
    const variables = libraries.variables;
    for (const variable of variables.variables || []) add("variable", variable);
    const fonts = libraries.fonts;
    for (const font of [...fonts.used || [], ...fonts.available || []]) {
      const family = typeof font.fontName === "object" && font.fontName ? font.fontName.family : String(font.family || "");
      const style = typeof font.fontName === "object" && font.fontName ? font.fontName.style : String(font.style || "");
      add("font", { name: `${family} ${style}`.trim(), family, style });
    }
    for (const page of libraries.pages) add("page", page);
    return { query, types: types ? Array.from(types) : void 0, count: total, results };
  }
  async function createFrame(params) {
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
    const fontName = {
      family: String(params.fontFamily || "Inter"),
      style: String(params.fontStyle || "Regular")
    };
    const loadedFontName = await loadFontWithFallback(fontName);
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
    const fontName = isMixed(node.fontName) ? { family: "Inter", style: "Regular" } : node.fontName;
    node.fontName = await loadFontWithFallback(fontName);
    node.characters = text;
    selectAndCommit([node]);
    return serializeNode(node, 0, "full");
  }
  async function setFills(params) {
    const paint = makeSolidPaint(String(params.color || params.fillColor || "#18A0FB"), numberOrUndefined(params.opacity));
    return mutateNodes(params, "set_fills", (node) => {
      requireMixin(node, "fills", "fills");
      node.fills = params.mode === "append" && Array.isArray(node.fills) ? [...node.fills, paint] : [paint];
      return { fills: serializePaints(node.fills) };
    });
  }
  async function setStrokes(params) {
    const paint = makeSolidPaint(String(params.color || params.strokeColor || "#111827"), numberOrUndefined(params.opacity));
    return mutateNodes(params, "set_strokes", (node) => {
      requireMixin(node, "strokes", "strokes");
      node.strokes = params.mode === "append" && Array.isArray(node.strokes) ? [...node.strokes, paint] : [paint];
      if (params.strokeWeight != null && "strokeWeight" in node) node.strokeWeight = Number(params.strokeWeight);
      return { strokes: serializePaints(node.strokes), strokeWeight: node.strokeWeight };
    });
  }
  async function moveNodes(params) {
    return mutateNodes(params, "move_nodes", (node) => {
      requireMixin(node, "x", "position");
      if (params.x != null) node.x = Number(params.x);
      if (params.y != null) node.y = Number(params.y);
      return { x: node.x, y: node.y };
    });
  }
  async function resizeNodes(params) {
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
    return mutateNodes(params, "set_corner_radius", (node) => {
      requireMixin(node, "cornerRadius", "corner radius");
      if (params.cornerRadius != null) node.cornerRadius = Number(params.cornerRadius);
      if (params.topLeftRadius != null && "topLeftRadius" in node) node.topLeftRadius = Number(params.topLeftRadius);
      if (params.topRightRadius != null && "topRightRadius" in node) node.topRightRadius = Number(params.topRightRadius);
      if (params.bottomLeftRadius != null && "bottomLeftRadius" in node) node.bottomLeftRadius = Number(params.bottomLeftRadius);
      if (params.bottomRightRadius != null && "bottomRightRadius" in node) node.bottomRightRadius = Number(params.bottomRightRadius);
      return { cornerRadius: isMixed(node.cornerRadius) ? "mixed" : node.cornerRadius };
    });
  }
  async function setAutoLayout(params) {
    const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
    if (node.type !== "FRAME" && node.type !== "COMPONENT" && node.type !== "INSTANCE") throw new Error("Node does not support auto layout.");
    applyAutoLayout(node, params);
    selectAndCommit([node]);
    return serializeNode(node, 0, "full");
  }
  async function deleteNodes(params) {
    const nodes = await requireSceneNodes(getNodeIds(params));
    const results = nodes.map((node) => ({ nodeId: node.id, nodeName: node.name, removed: true }));
    for (const node of nodes) node.remove();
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
      const siblings = parent.children;
      const currentIndex = siblings.indexOf(node);
      const targetIndex = order === "sendToBack" ? 0 : order === "bringForward" ? Math.min(currentIndex + 1, siblings.length - 1) : order === "sendBackward" ? Math.max(currentIndex - 1, 0) : siblings.length - 1;
      parent.insertChild(targetIndex, node);
      return { order, index: targetIndex };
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
        bounds,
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
        const aRight = a.bounds.x + a.bounds.width;
        const bRight = b.bounds.x + b.bounds.width;
        const aBottom = a.bounds.y + a.bounds.height;
        const bBottom = b.bounds.y + b.bounds.height;
        const overlapX = a.bounds.x < bRight && b.bounds.x < aRight;
        const overlapY = a.bounds.y < bBottom && b.bounds.y < aBottom;
        pairs.push({
          a: a.nodeId,
          b: b.nodeId,
          horizontalGap: overlapX ? 0 : round(aRight <= b.bounds.x ? b.bounds.x - aRight : a.bounds.x - bRight),
          verticalGap: overlapY ? 0 : round(aBottom <= b.bounds.y ? b.bounds.y - aBottom : a.bounds.y - bBottom),
          overlaps: overlapX && overlapY,
          alignmentDelta: {
            left: round(b.bounds.x - a.bounds.x),
            centerX: round(b.center.x - a.center.x),
            right: round(bRight - aRight),
            top: round(b.bounds.y - a.bounds.y),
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
        if (align === "left") node.x = union.x;
        else if (align === "centerX") node.x = union.x + union.width / 2 - box.width / 2;
        else if (align === "right") node.x = union.x + union.width - box.width;
        else if (align === "top") node.y = union.y;
        else if (align === "centerY") node.y = union.y + union.height / 2 - box.height / 2;
        else if (align === "bottom") node.y = union.y + union.height - box.height;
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
          node[axis] = cursor;
          cursor += requireBounds(node)[size] + Number(params.spacing);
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
          node[axis] = cursor;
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
  async function setLayoutGrid(params) {
    var _a;
    const nodes = await getNodesFromParamsOrSelection(params);
    if (nodes.length === 0) throw new Error("nodeId or current selection is required.");
    const node = nodes[0];
    const anyNode = node;
    if (!("layoutGrids" in anyNode)) throw new Error("Node does not support layout grids.");
    const grid = parseLayoutGrid(__spreadProps(__spreadValues({}, params), { offset: (_a = params.offset) != null ? _a : params.margin }));
    anyNode.layoutGrids = [grid];
    selectAndCommit([node]);
    return { nodeId: node.id, nodeName: node.name, layoutGrids: anyNode.layoutGrids };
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
      let newName = pattern ? oldName.replace(new RegExp(pattern, params.regex === false ? "" : "g"), replacement) : oldName;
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
    const useRegex = params.regex === true;
    const matcher = useRegex ? new RegExp(find, "g") : null;
    const results = [];
    await walk(root, async (node) => {
      if (node.type !== "TEXT") return;
      const text = node;
      const original = text.characters;
      const next = matcher ? original.replace(matcher, replace) : original.split(find).join(replace);
      if (next === original) return;
      text.fontName = await loadFontWithFallback(isMixed(text.fontName) ? { family: "Inter", style: "Regular" } : text.fontName);
      text.characters = next;
      results.push({ nodeId: text.id, nodeName: text.name, oldText: original, newText: next });
    });
    figma.commitUndo();
    return { count: results.length, results };
  }
  async function setEffects(params) {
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
    const style = figma.createTextStyle();
    style.name = String(params.name || "Text Style");
    const fontName = await loadFontWithFallback({ family: String(params.fontFamily || "Inter"), style: String(params.fontStyle || "Regular") });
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
    const style = await findStyle(params);
    if (!style || !("paints" in style)) throw new Error("Paint style not found.");
    if (params.name) style.name = String(params.name);
    style.paints = [makeSolidPaint(String(params.color || params.fillColor || "#18A0FB"), numberOrUndefined(params.opacity))];
    return serializeStyle(style);
  }
  async function deleteStyle(params) {
    const style = await findStyle(params);
    if (!style || typeof style.remove !== "function") throw new Error("Style not found.");
    const result = serializeStyle(style);
    style.remove();
    return { deleted: true, style: result };
  }
  async function applyStyleToNode(params) {
    const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
    const style = await findStyle(params);
    if (!style) throw new Error("Style not found.");
    const styleType = String(params.styleType || inferStyleType(style));
    const anyNode = node;
    if (styleType === "fill" || styleType === "paint") anyNode.fillStyleId = style.id;
    else if (styleType === "stroke") anyNode.strokeStyleId = style.id;
    else if (styleType === "text") anyNode.textStyleId = style.id;
    else if (styleType === "effect") anyNode.effectStyleId = style.id;
    else if (styleType === "grid") anyNode.gridStyleId = style.id;
    else throw new Error(`Unsupported styleType: ${styleType}`);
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
    if (typeof anyNode.setBoundVariable !== "function") throw new Error("Node does not support variable binding.");
    anyNode.setBoundVariable(field, variable);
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
    const variable = api.createVariable(String(params.name || "Variable"), collection, String(params.resolvedType || params.type || "COLOR"));
    return serializeVariable(variable);
  }
  async function setVariableValue(params) {
    var _a;
    const variable = await getVariable(String(params.variableId || params.variableName || ""));
    const collectionRef = params.collectionId || params.collectionName || variable.variableCollectionId;
    const collection = await getVariableCollection(String(collectionRef || ""));
    const modeId = String(params.modeId || params.modeName || collection.defaultModeId);
    const resolvedModeId = ((_a = collection.modes.find((mode) => mode.modeId === modeId || mode.name === modeId)) == null ? void 0 : _a.modeId) || modeId;
    variable.setValueForMode(resolvedModeId, parseVariableValue(params.value, variable.resolvedType));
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
    const results = [];
    for (const node of nodes) {
      if (node.type !== "GROUP") throw new Error(`Node ${node.id} is not a GROUP.`);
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
    instance.swapComponent(component);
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
    node.reactions = Array.isArray(params.reactions) ? params.reactions : [];
    selectAndCommit([node]);
    return { nodeId: node.id, reactions: node.reactions };
  }
  async function removeReactions(params) {
    const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
    if (!("reactions" in node)) throw new Error("Node does not support prototype reactions.");
    node.reactions = [];
    selectAndCommit([node]);
    return { nodeId: node.id, reactions: [] };
  }
  async function getScreenshot(params) {
    const nodeIds = getNodeIds(params);
    const nodes = nodeIds.length > 0 ? await requireSceneNodes(nodeIds) : [figma.currentPage.selection[0] || figma.currentPage];
    const format = String(params.format || "PNG").toUpperCase();
    const scale = Number(params.scale || 1);
    return { exports: await exportNodes(nodes, format, scale, bytesToBase64) };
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
      if (!id) throw new Error("Each diagram node requires an id.");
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
      if (!from || !to) throw new Error(`Diagram edge references an unknown node: ${String(edge.from)} -> ${String(edge.to)}`);
      const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
      const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
      const line = figma.createLine();
      line.name = `Edge: ${String(edge.from)} -> ${String(edge.to)}`;
      line.x = start.x;
      line.y = start.y;
      line.resize(Math.max(1, distance(start, end)), 0);
      line.rotation = Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI;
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
      screen.fills = [makeSolidPaint(String(params.backgroundColor || "#FFFFFF"))];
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
      throw new FigmaLoadTimeoutError(loadTimeoutMessage({ nodeId: id }, error.attempts, error.elapsedMs), error.attempts, error.elapsedMs, error.original);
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
    if (nodeIds.length === 0) throw new Error("nodeIds is required.");
    return Promise.all(nodeIds.map(requireSceneNode));
  }
  function getNodeIds(params) {
    if (Array.isArray(params.nodeIds)) return params.nodeIds.map((id) => normalizeNodeId(String(id)));
    if (typeof params.nodeId === "string" && params.nodeId) return [normalizeNodeId(params.nodeId)];
    return [];
  }
  async function runSearch(params, command, visit) {
    const skipInvisible = params.skipInvisibleInstanceChildren === true;
    const previousSkip = figma.skipInvisibleInstanceChildren;
    if (skipInvisible) figma.skipInvisibleInstanceChildren = true;
    try {
      if (typeof params.nodeId === "string" && params.nodeId) {
        await visit(await requireNode(params.nodeId));
        return void 0;
      }
      const pageIds = Array.isArray(params.pageIds) ? new Set(params.pageIds.map((id) => normalizeNodeId(String(id)))) : null;
      if (params.scope === "document" || pageIds) {
        const pages = figma.root.children.filter((page) => !pageIds || pageIds.has(page.id));
        if (pageIds && pages.length === 0) throw new Error(`None of pageIds were found: ${Array.from(pageIds).join(", ")}`);
        const timeBudgetMs = params.timeBudgetMs == null ? void 0 : clamp(Number(params.timeBudgetMs), 1e3, 6e5);
        return searchPages(pages, (page) => visit(page), { timeBudgetMs, command });
      }
      markPageLoaded(figma.currentPage.id);
      await visit(figma.currentPage);
      return void 0;
    } finally {
      if (skipInvisible) figma.skipInvisibleInstanceChildren = previousSkip;
    }
  }
  function typeSet(value) {
    return Array.isArray(value) && value.length > 0 ? new Set(value.map(String)) : null;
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
    if (Array.isArray(params.nodeIds) && params.nodeIds.length > 0) return requireSceneNodes(getNodeIds(params));
    if (typeof params.nodeId === "string" && params.nodeId) {
      const node = await requireSceneNode(params.nodeId);
      if ("children" in node) return [...node.children].filter((child) => "remove" in child);
      return [node];
    }
    return [...figma.currentPage.selection];
  }
  function requireBounds(node) {
    const bounds = getBounds(node);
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
    const fontName = await loadFontWithFallback({
      family: String(params.fontFamily || "Inter"),
      style: String(params.fontStyle || "Regular")
    });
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
    const paint = { type: "SOLID", color: { r, g, b } };
    const finalOpacity = opacity == null ? a : opacity;
    if (finalOpacity !== 1) paint.opacity = finalOpacity;
    return paint;
  }
  function hexToRgba(hex) {
    const clean = hex.replace("#", "");
    const value = Number.parseInt(clean.length === 3 ? clean.split("").map((char) => char + char).join("") : clean, 16);
    if (clean.length === 8) {
      return { r: (value >> 24 & 255) / 255, g: (value >> 16 & 255) / 255, b: (value >> 8 & 255) / 255, a: (value & 255) / 255 };
    }
    return { r: (value >> 16 & 255) / 255, g: (value >> 8 & 255) / 255, b: (value & 255) / 255, a: 1 };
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
  async function loadFontWithFallback(fontName) {
    try {
      await figma.loadFontAsync(fontName);
      return fontName;
    } catch (e) {
      const fallback = { family: "Inter", style: "Regular" };
      await figma.loadFontAsync(fallback);
      return fallback;
    }
  }
  function serializeStyle(style) {
    return {
      id: style.id,
      key: style.key,
      name: style.name,
      type: style.type,
      description: style.description || void 0,
      paints: style.paints ? serializePaints(style.paints) : void 0,
      fontName: style.fontName || void 0,
      fontSize: style.fontSize || void 0,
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
  async function findStyle(params) {
    const id = String(params.styleId || params.id || "");
    const name = String(params.styleName || params.name || "");
    const styles = [
      ...await getLocalStyles("Paint"),
      ...await getLocalStyles("Text"),
      ...await getLocalStyles("Effect"),
      ...await getLocalStyles("Grid")
    ];
    return styles.find((style) => style.id === id || style.key === id || name && style.name === name);
  }
  function inferStyleType(style) {
    if ("fontName" in style) return "text";
    if ("effects" in style) return "effect";
    if ("layoutGrids" in style) return "grid";
    return "paint";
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
    const collection = collections.find((item) => item.id === idOrName || item.name === idOrName) || collections[0];
    if (!collection) throw new Error("Variable collection not found.");
    return collection;
  }
  async function getVariable(idOrName) {
    const api = requireVariablesApi();
    if (idOrName && typeof api.getVariableByIdAsync === "function") {
      const variable2 = await api.getVariableByIdAsync(idOrName);
      if (variable2) return variable2;
    }
    const variables = await callMaybeAsync(api, "getLocalVariables");
    const variable = variables.find((item) => item.id === idOrName || item.name === idOrName);
    if (!variable) throw new Error("Variable not found.");
    return variable;
  }
  function parseVariableValue(value, type) {
    if (type === "COLOR" && typeof value === "string") {
      const { r, g, b, a } = hexToRgba(value);
      return { r, g, b, a };
    }
    return value;
  }
  function parseEffects(value) {
    if (Array.isArray(value)) return value;
    return [];
  }
  function parseLayoutGrid(params) {
    const pattern = String(params.pattern || "COLUMNS");
    return {
      pattern,
      sectionSize: Number(params.sectionSize || 8),
      visible: params.visible !== false,
      color: hexToRgbaPaint(String(params.color || "#FF000033")),
      alignment: String(params.alignment || "MIN"),
      gutterSize: Number(params.gutterSize || 0),
      offset: Number(params.offset || 0),
      count: Number(params.count || 5)
    };
  }
  function hexToRgbaPaint(color) {
    const { r, g, b, a } = hexToRgba(color);
    return { r, g, b, a };
  }
  function findPage(params) {
    const pageId = String(params.pageId || "");
    const pageName2 = String(params.pageName || params.name || "");
    const page = figma.root.children.find((candidate) => candidate.id === pageId || !!pageName2 && candidate.name === pageName2);
    if (!page) throw new Error("Page not found.");
    return page;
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
    if (select) figma.currentPage.selection = nodes;
    figma.commitUndo();
    return { type, count: results.length, results };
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
    figma.currentPage.selection = nodes;
    if (zoom) figma.viewport.scrollAndZoomIntoView(nodes);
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
