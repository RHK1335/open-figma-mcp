import {
  collectBoundVariableIds,
  createContext,
  describeStyleVars,
  describeVariable,
  DetailLevel,
  getAbsoluteBounds,
  getBounds,
  isHidden,
  isMixed,
  resolveVariableValues,
  round,
  safe,
  serializeNode,
  serializePaints,
  serializeTree,
  summarizeComponent
} from "./serialize";
import { exportNodes } from "./export";
import {
  ensurePageLoaded,
  FigmaLoadTimeoutError,
  findMatches,
  foldText,
  getActivity,
  getLastLoadFailure,
  isFigmaLoadTimeout,
  loadTimeoutMessage,
  isWindowHidden,
  markPageLoaded,
  recordLoadFailure,
  searchPages,
  setActivity,
  visitOutcome,
  setWindowHidden,
  withLoadRetry,
  type Match,
  type PageSearchReport,
  type VisitResult
} from "./pages";

figma.showUI(__html__, { width: 280, height: 156 });

// On (the default in Dev Mode), Figma leaves hidden instance layers out of every read without a word.
figma.skipInvisibleInstanceChildren = false;

type BridgeRequest = {
  id: string;
  command: string;
  params?: Record<string, unknown>;
};

type AnyNode = BaseNode & Record<string, any>;

figma.ui.onmessage = async (message: BridgeRequest | { type: string; width?: number; height?: number; hidden?: boolean }) => {
  if (!message || !("id" in message)) {
    // Sent on every (re)connection: the bridge knows nothing about this file until it gets a status.
    if (message?.type === "ui-ready") postPluginStatus();
    if (message?.type === "window-visibility") {
      setWindowHidden(message.hidden === true);
      postPluginStatus();
    }
    if (message?.type === "resize-ui") {
      figma.ui.resize(Number(message.width || 280), Number(message.height || 156));
    }
    return;
  }

  // While a request runs, tell the bridge every few seconds that the plugin is still
  // working (and on what), so a slow page load is not mistaken for a dead plugin.
  // The message has no top-level id, so bridges that predate it ignore it.
  const startedAt = Date.now();
  running.add(message.id);
  setActivity({ stage: "running", command: message.command, pageId: undefined, pageName: undefined, nodeId: undefined, attempt: undefined });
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

const PROGRESS_INTERVAL_MS = 5000;

/** Requests in progress. Several can overlap, but there is only one activity record. */
const running = new Set<string>();

/** The activity record, unless it may describe another request that runs at the same time. */
function ownActivity(command: string) {
  return running.size <= 1 ? getActivity() : { stage: "running", command };
}

/** Error text for the bridge. Figma's own error only blames the network; say what is really wrong. */
function describeError(error: unknown, command: string, elapsedMs: number) {
  const text = error instanceof Error ? error.message : String(error);
  if (error instanceof FigmaLoadTimeoutError || !isFigmaLoadTimeout(error)) return text;
  const activity: ReturnType<typeof getActivity> = ownActivity(command);
  const target = { pageId: activity?.pageId, pageName: activity?.pageName, nodeId: activity?.nodeId };
  recordLoadFailure({ command, ...target, attempts: 1, elapsedMs, error: text });
  return `${loadTimeoutMessage(target, 1, elapsedMs, true)} (while running ${command})`;
}

// Figma always has the open page loaded.
markPageLoaded(figma.currentPage.id);
figma.on("currentpagechange", () => markPageLoaded(figma.currentPage.id));
figma.on("selectionchange", postPluginStatus);
figma.on("currentpagechange", postPluginStatus);
postPluginStatus();

async function handleCommand(message: BridgeRequest) {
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
      return serializeTree(await requireNode(String(params.nodeId)), Number(params.depth ?? 2), createContext("full"));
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

/** Read commands that accept pageId as "the page that holds the node": loaded first. */
const PAGE_HINT_COMMANDS = new Set(["get_node", "get_nodes_info", "get_design_context", "get_screenshot"]);

async function preloadHintedPage(params: Record<string, unknown>, command: string) {
  if (typeof params.pageId !== "string" || !params.pageId) return;
  await ensurePageLoaded(findPage({ pageId: normalizeNodeId(params.pageId) }) as any, { command });
}

/** Loads a page (Figma keeps it loaded for the session) without switching to it. */
async function loadPage(params: Record<string, unknown>) {
  const page = findPage(params);
  const result = await ensurePageLoaded(page as any, { command: "load_page" });
  return { ...result, name: page.name, childCount: page.children.length };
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

async function getDocument(params: Record<string, unknown>) {
  const depth = clamp(Number(params.depth ?? 2), 0, 6);
  const ctx = createContext(parseDetail(params.detail));
  const pages: unknown[] = [];
  for (const page of figma.root.children) {
    try {
      if (depth > 0) await ensurePageLoaded(page as any, { command: "get_document" });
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

async function getNodesInfo(params: Record<string, unknown>) {
  const ctx = createContext(parseDetail(params.detail));
  return readEach(getNodeIds(params), async (id) => serializeTree(await requireSceneNode(id), Number(params.depth ?? 1), ctx));
}

/** One result per id. A node that cannot be read becomes { nodeId, error }; only if none can be read is it an error. */
async function readEach<T>(nodeIds: string[], read: (nodeId: string) => Promise<T>): Promise<Array<T | { nodeId: string; error: string }>> {
  if (nodeIds.length === 0) throw new Error("nodeIds is required.");
  const failures: unknown[] = [];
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

function joinErrors(errors: unknown[]) {
  return errors.length === 1 ? errors[0] : new Error(Array.from(new Set(errors.map(errorText))).join(" | "));
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function getDesignContext(params: Record<string, unknown>) {
  const depth = clamp(Number(params.depth ?? 2), 0, 6);
  const ctx = createContext(parseDetail(params.detail));
  const nodeIds = getNodeIds(params);
  // nodeIds, or several selected nodes: one tree per node (an array), like figma_get_nodes_info.
  if (Array.isArray(params.nodeIds)) return readEach(nodeIds, async (id) => serializeTree(await requireNode(id), depth, ctx));
  const { selection } = figma.currentPage;
  if (nodeIds.length === 0 && selection.length > 1) return Promise.all(selection.map((node) => serializeTree(node, depth, ctx)));
  const root = nodeIds.length > 0 ? await requireNode(nodeIds[0]) : selection[0] || figma.currentPage;
  return serializeTree(root, depth, ctx);
}

async function searchNodes(params: Record<string, unknown>) {
  const query = String(params.query || "");
  const ctx = createContext("compact");
  const found = await collectMatches(params, "search_nodes", {
    match: { query, types: nodeTypes(params.types) },
    limit: clamp(Number(params.limit ?? 50), 1, 500),
    toEntry: (node) => serializeTree(node, 0, ctx, false)
  });
  return { query, ...found };
}

type Collect = {
  match: Match;
  limit: number;
  toEntry: (node: AnyNode) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Leave out page, parentId and absoluteBounds; the text says so in the result. */
  omitted?: string;
};

/**
 * Shared by the three search tools: collects matches under the search roots, up to limit, after
 * skipping offset matches. Looks one match past the limit, so truncated is false when there are
 * exactly limit matches (except when whole pages were left unsearched).
 */
async function collectMatches(params: Record<string, unknown>, command: string, options: Collect) {
  const { limit } = options;
  const offset = Math.max(0, Number(params.offset ?? 0) || 0);
  const manyRoots = getNodeIds(params).length > 1;
  const results: Record<string, unknown>[] = [];
  const pages: Record<string, string> = {};
  const seen = new Set<string>();
  const hiddenCache = new Map<string, boolean>();
  let skipped = 0;
  let hiddenSkipped = 0;

  const report = await runSearch(params, command, async (root) => {
    const page = pageOf(root);
    for (const node of findMatches(root as any, options.match) as AnyNode[]) {
      if (manyRoots) {
        // One root can contain another.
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

  return {
    count: results.length,
    ...report,
    ...(report.reason === "limit" ? { nextOffset: offset + results.length } : {}),
    ...(hiddenSkipped > 0 ? { hiddenSkipped } : {}),
    ...(options.omitted ? { omitted: options.omitted } : { pages }),
    results
  };
}

async function scanTextNodes(params: Record<string, unknown>) {
  const minimal = params.detail === "minimal";
  const styleNames = new Map<string, Promise<string | undefined>>();
  const styleName = (id: string) => {
    if (!styleNames.has(id)) {
      styleNames.set(id, (async () => {
        try {
          return (await figma.getStyleByIdAsync(id))?.name;
        } catch {
          return undefined;
        }
      })());
    }
    return styleNames.get(id) as Promise<string | undefined>;
  };
  return collectMatches(params, "scan_text_nodes", {
    match: { types: new Set(["TEXT"]) },
    limit: clamp(Number(params.limit ?? 500), 1, 2000),
    omitted: minimal ? "detail is minimal: font, size, color, position, page and parent are left out" : undefined,
    toEntry: async (node) => {
      const entry: Record<string, unknown> = minimal ? { id: node.id, characters: node.characters } : await describeText(node as unknown as TextNode);
      // characters is what was typed; with a text case set, the canvas shows something else.
      const textCase = safe(() => node.textCase);
      if (isMixed(textCase)) entry.textCase = "mixed";
      else if (textCase && textCase !== "ORIGINAL") entry.textCase = textCase;
      return entry;
    }
  });

  async function describeText(text: TextNode) {
    const entry: Record<string, unknown> = {
      id: text.id,
      name: text.name,
      characters: text.characters,
      bounds: getBounds(text),
      fontName: isMixed(text.fontName) ? "mixed" : text.fontName,
      fontSize: isMixed(text.fontSize) ? "mixed" : text.fontSize
    };
    const textStyleId = text.textStyleId as unknown;
    if (isMixed(textStyleId)) entry.textStyle = "mixed";
    else if (typeof textStyleId === "string" && textStyleId) entry.textStyle = (await styleName(textStyleId)) || textStyleId;
    const fills = text.fills as unknown;
    if (isMixed(fills)) entry.fills = "mixed";
    else if (Array.isArray(fills) && fills.length > 0) entry.fills = serializePaints(fills);
    return entry;
  }
}

async function scanNodesByTypes(params: Record<string, unknown>) {
  const types = nodeTypes(params.types);
  if (!types) throw new Error("types must be a non-empty array.");
  const ctx = createContext("compact");
  const found = await collectMatches(params, "scan_nodes_by_types", {
    match: { types },
    limit: clamp(Number(params.limit ?? 500), 1, 2000),
    toEntry: (node) => serializeTree(node, 0, ctx, false)
  });
  return { types: Array.from(types), ...found };
}

async function getReactions(params: Record<string, unknown>) {
  const node = await requireNode(String(params.nodeId)) as AnyNode;
  const reactionsOf = (item: AnyNode): readonly unknown[] => safe(() => item.reactions) || [];
  // Prototype links usually sit on a button inside the frame, not on the frame that was asked about.
  const inside: AnyNode[] = typeof node.findAll === "function" ? node.findAll((item: AnyNode) => reactionsOf(item).length > 0) : [];
  return {
    nodeId: node.id,
    nodeName: node.name,
    reactions: reactionsOf(node),
    ...(inside.length > 0 ? { nodesInsideWithReactions: inside.map((item) => ({ nodeId: item.id, nodeName: item.name })) } : {})
  };
}

function getViewport() {
  const viewport = figma.viewport as any;
  return {
    center: viewport.center,
    zoom: viewport.zoom,
    bounds: viewport.bounds || undefined
  };
}

async function getFonts(params: Record<string, unknown>) {
  const used = new Map<string, FontName>();
  const hiddenCache = new Map<string, boolean>();
  let hiddenSkipped = 0;
  const report = await runSearch(params, "get_fonts", (root) => {
    for (const node of findMatches(root as any, { types: new Set(["TEXT"]) })) {
      if (params.includeHidden === false && isHidden(node, hiddenCache)) {
        hiddenSkipped += 1;
        continue;
      }
      for (const fontName of fontsOf(node as unknown as TextNode)) used.set(`${fontName.family}::${fontName.style}`, fontName);
    }
    return false;
  });

  let available: unknown[] | undefined;
  const listFonts = (figma as any).listAvailableFontsAsync;
  if (typeof listFonts === "function" && params.includeAvailable === true) {
    available = await listFonts.call(figma);
  }

  return { used: Array.from(used.values()), available, ...report, ...(hiddenSkipped > 0 ? { hiddenSkipped } : {}) };
}

/** Every font of a text node, also when parts of it use different fonts. */
function fontsOf(text: TextNode): FontName[] {
  if (!isMixed(text.fontName)) return [text.fontName as FontName];
  const segments = safe(() => text.getStyledTextSegments(["fontName"]));
  return Array.isArray(segments) ? segments.map((segment) => segment.fontName) : [];
}

async function getStyles() {
  const paint = await getLocalStyles("Paint");
  const text = await getLocalStyles("Text");
  const effect = await getLocalStyles("Effect");
  const grid = await getLocalStyles("Grid");
  const ctx = createContext("compact");
  const describe = (styles: any[]) => Promise.all(styles.map(async (style) => ({ ...serializeStyle(style), vars: await describeStyleVars(style, ctx) })));
  return {
    paintStyles: await describe(paint),
    textStyles: await describe(text),
    effectStyles: await describe(effect),
    gridStyles: await describe(grid)
  };
}

async function getVariableDefs(params: Record<string, unknown> = {}) {
  const api = getVariablesApi();
  if (!api) return { collections: [], variables: [], warning: "Variables API is not available in this Figma runtime." };
  if (typeof params.nodeId === "string" && params.nodeId) return getUsedVariableDefs(await requireNode(params.nodeId));
  const collections = await callMaybeAsync(api, "getLocalVariableCollections");
  const variables = await callMaybeAsync(api, "getLocalVariables");
  const ctx = createContext("compact");
  for (const collection of collections || []) ctx.collections.set(collection.id, Promise.resolve(collection));
  for (const variable of variables || []) ctx.variableObjects.set(variable.id, Promise.resolve(variable));
  return {
    collections: (collections || []).map((collection: any) => serializeVariableCollection(collection)),
    variables: await Promise.all((variables || []).map(async (variable: any) => ({ ...serializeVariable(variable), values: await resolveVariableValues(variable, ctx) })))
  };
}

/**
 * Every variable bound anywhere under `root`, including library (remote) variables, which
 * getLocalVariables never returns. Same shape as the local listing plus collection name / remote.
 */
async function getUsedVariableDefs(root: BaseNode) {
  const ids = new Set<string>();
  await walk(root, async (node) => collectBoundVariableIds(node as AnyNode, ids));
  const ctx = createContext("full");
  const api = getVariablesApi();
  const variables: unknown[] = [];
  const collections = new Map<string, unknown>();
  for (const id of ids) {
    let variable: any = null;
    try {
      variable = await api.getVariableByIdAsync(id);
    } catch {
      variable = null;
    }
    if (!variable) {
      variables.push({ id, unresolved: true });
      continue;
    }
    const info = await describeVariable(id, ctx);
    const entry: Record<string, unknown> = { ...serializeVariable(variable), values: await resolveVariableValues(variable, ctx) };
    if (info?.collection) entry.collection = info.collection;
    if (variable.remote === true) entry.remote = true;
    variables.push(entry);
    const collectionId = variable.variableCollectionId;
    if (collectionId && !collections.has(collectionId)) {
      try {
        const collection = await api.getVariableCollectionByIdAsync(collectionId);
        if (collection) {
          const serialized: Record<string, unknown> = serializeVariableCollection(collection);
          if (collection.remote === true) serialized.remote = true;
          collections.set(collectionId, serialized);
        }
      } catch {
        // collection details are optional
      }
    }
  }
  return { nodeId: root.id, collections: Array.from(collections.values()), variables };
}

/**
 * Components defined in this file (all pages). Variants are grouped under their
 * COMPONENT_SET; components outside a set are listed on their own.
 */
async function getLocalComponents() {
  // Page by page: with documentAccess "dynamic-page", find* on figma.root is refused
  // unless figma.loadAllPagesAsync() ran, which is what made large files time out.
  // A page that cannot be loaded is listed in skippedPages instead of failing the whole list.
  const nodes: AnyNode[] = [];
  const types = new Set(["COMPONENT_SET", "COMPONENT"]);
  const report = await searchPages(figma.root.children as any, (page) => {
    for (const node of findMatches(page, { types })) nodes.push(node as AnyNode);
    return false;
  }, { command: "get_local_components", timeBudgetMs: COMPONENT_BUDGET_MS });
  const components: unknown[] = [];
  for (const node of nodes) {
    if (node.type === "COMPONENT" && node.parent?.type === "COMPONENT_SET") continue;
    components.push(await summarizeComponent(node));
  }
  return report.truncated
    ? { components, truncated: true, reason: report.reason, skippedPages: report.skippedPages }
    : { components };
}

const COMPONENT_BUDGET_MS = 240000;

async function getAnnotations(params: Record<string, unknown>) {
  const annotations: unknown[] = [];
  const pluginKeys = (node: AnyNode): string[] =>
    (safe(() => node.getPluginDataKeys()) || []).filter((key: string) => key.toLowerCase().includes("annotation"));
  const notes = (node: AnyNode): any[] => {
    const list = safe(() => node.annotations);
    return Array.isArray(list) ? list : [];
  };
  const isAnnotated = (node: AnyNode) => notes(node).length > 0 || pluginKeys(node).length > 0;
  let categories: Map<string, string> | undefined;

  const report = await runSearch(params, "get_annotations", async (root) => {
    const anyRoot = root as AnyNode;
    const nodes: AnyNode[] = typeof anyRoot.findAll === "function" ? [...anyRoot.findAll(isAnnotated)] : [];
    if (root.type !== "PAGE" && isAnnotated(anyRoot)) nodes.unshift(anyRoot);
    for (const node of nodes) {
      const entry: Record<string, unknown> = { nodeId: node.id, nodeName: node.name };
      if (isHidden(node)) entry.hidden = true;
      const own = notes(node);
      if (own.some((note) => note.categoryId) && !categories) categories = await annotationCategories();
      entry.annotations = own.map((note) => ({ ...note, category: note.categoryId ? categories?.get(note.categoryId) : undefined }));
      const keys = pluginKeys(node);
      if (keys.length > 0) entry.pluginData = Object.fromEntries(keys.map((key) => [key, node.getPluginData(key)]));
      annotations.push(entry);
    }
    return false;
  });
  return { annotations, ...report };
}

async function annotationCategories() {
  try {
    const list = await (figma as any).annotations.getAnnotationCategoriesAsync();
    return new Map<string, string>(list.map((category: any) => [category.id, category.label]));
  } catch {
    return new Map<string, string>();
  }
}

async function exportTokens() {
  const styles = await getStyles();
  const variables = await getVariableDefs();
  return { styles, variables };
}

async function getLibraries(params: Record<string, unknown>) {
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

async function searchDesignSystem(params: Record<string, unknown>) {
  const query = String(params.query || "");
  const folded = foldText(query);
  const limit = clamp(Number(params.limit ?? 50), 1, 500);
  const types = Array.isArray(params.types) && params.types.length > 0 ? new Set(params.types.map(String)) : null;
  const wants = (...names: string[]) => !types || names.some((name) => types.has(name));
  const results: Record<string, unknown[]> = {
    component: [],
    paintStyle: [],
    textStyle: [],
    effectStyle: [],
    gridStyle: [],
    variable: [],
    font: [],
    page: []
  };
  const matches: Record<string, number> = {};
  let total = 0;

  const add = (type: string, items: any[]) => {
    if (!wants(type)) return;
    for (const item of items) {
      if (folded && !foldText(String(item.name || "")).includes(folded)) continue;
      matches[type] = (matches[type] || 0) + 1;
      if (total >= limit) continue;
      results[type].push({ type, ...item });
      total += 1;
    }
  };

  // Collect only what was asked for: components need every page loaded.
  let skippedPages: unknown;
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
  // Text can use fonts that no page but the open one shows here, so say which page was read.
  let fontsFrom: unknown;
  if (wants("font")) {
    fontsFrom = { scope: "page", id: figma.currentPage.id, name: figma.currentPage.name };
    add("font", (await getFonts({})).used.map(({ family, style }) => ({ name: `${family} ${style}`.trim(), family, style })));
  }
  add("page", getPages());

  const matched = Object.values(matches).reduce((sum, count) => sum + count, 0);
  return {
    query,
    types: types ? Array.from(types) : undefined,
    count: total,
    truncated: matched > total || skippedPages !== undefined,
    matches,
    skippedPages,
    fontsFrom,
    results
  };
}

async function createFrame(params: Record<string, unknown>) {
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

async function createRectangle(params: Record<string, unknown>) {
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

async function createEllipse(params: Record<string, unknown>) {
  const parent = await getParentNode(params.parentId);
  const ellipse = figma.createEllipse();
  ellipse.name = String(params.name || "Ellipse");
  setNodePositionAndSize(ellipse, params, 120, 120);
  ellipse.fills = [makeSolidPaint(String(params.fillColor || "#18A0FB"))];
  parent.appendChild(ellipse);
  selectAndCommit([ellipse]);
  return serializeNode(ellipse, 0, "compact");
}

async function createText(params: Record<string, unknown>) {
  const parent = await getParentNode(params.parentId);
  const loadedFontName = await loadRequestedFont(params);
  const textNode = figma.createText();
  textNode.fontName = loadedFontName;
  textNode.fontSize = Number(params.fontSize ?? 16);
  textNode.characters = String(params.text || "");
  textNode.name = String(params.name || params.text || "Text");
  textNode.x = Number(params.x ?? 0);
  textNode.y = Number(params.y ?? 0);
  if (params.width != null && "resize" in textNode) {
    textNode.resize(Number(params.width), textNode.height);
  }
  textNode.fills = [makeSolidPaint(String(params.fillColor || "#111827"))];
  parent.appendChild(textNode);
  selectAndCommit([textNode]);
  return serializeNode(textNode, 0, "full");
}

async function importImage(params: Record<string, unknown>) {
  const parent = await getParentNode(params.parentId);
  const data = String(params.imageData || params.base64 || "");
  if (!data) throw new Error("imageData is required.");
  const image = figma.createImage(base64ToBytes(data));
  const rect = figma.createRectangle();
  rect.name = String(params.name || "Image");
  setNodePositionAndSize(rect, params, 200, 200);
  rect.fills = [{ type: "IMAGE", imageHash: image.hash, scaleMode: String(params.scaleMode || "FILL") as any }];
  parent.appendChild(rect);
  selectAndCommit([rect]);
  return serializeNode(rect, 0, "compact");
}

async function createComponent(params: Record<string, unknown>) {
  const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
  let component: ComponentNode;
  if (typeof (figma as any).createComponentFromNode === "function") {
    component = (figma as any).createComponentFromNode(node);
  } else {
    if (node.type !== "FRAME") throw new Error("create_component requires a FRAME node in this Figma runtime.");
    const frame = node as FrameNode;
    const parent = frame.parent as ChildrenMixin | null;
    const index = parent && "children" in parent ? (parent.children as readonly SceneNode[]).indexOf(frame) : -1;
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

async function createSection(params: Record<string, unknown>) {
  const section = figma.createSection();
  section.name = String(params.name || "Section");
  section.x = Number(params.x ?? 0);
  section.y = Number(params.y ?? 0);
  section.resizeWithoutConstraints(Number(params.width ?? 1600), Number(params.height ?? 1200));
  selectAndCommit([section], true);
  return serializeNode(section, 0, "compact");
}

async function createScreenFrames(params: Record<string, unknown>) {
  const projectName = String(params.projectName || "Untitled");
  const screens = Array.isArray(params.screens) ? params.screens as Record<string, unknown>[] : [];
  if (screens.length === 0) throw new Error("screens array is required.");

  const frameWidth = Number(params.frameWidth ?? 1440);
  const frameHeight = Number(params.frameHeight ?? 1024);
  const startX = Number(params.startX ?? 0);
  const startY = Number(params.startY ?? 0);
  const gap = Number(params.gap ?? 160);
  const columns = Math.max(1, Number(params.columns ?? 3));
  const fillColor = String(params.fillColor || "#FFFFFF");
  const created: SceneNode[] = [];
  const entries = [];

  let section: SectionNode | null = null;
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
    const width = Number(screen.width ?? frameWidth);
    const height = Number(screen.height ?? frameHeight);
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
      route: screen.route ? String(screen.route) : undefined,
      type: screen.type ? String(screen.type) : undefined,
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

async function setText(nodeId: string, text: string) {
  const node = await requireNode(nodeId);
  if (node.type !== "TEXT") throw new Error(`Node ${nodeId} is ${node.type}, not TEXT.`);
  // Setting characters on mixed text keeps the first character's style.
  await loadExistingFonts(node);
  node.characters = text;
  selectAndCommit([node]);
  return serializeNode(node, 0, "full");
}

async function setFills(params: Record<string, unknown>) {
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

async function setStrokes(params: Record<string, unknown>) {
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

async function moveNodes(params: Record<string, unknown>) {
  requireOneOf(params, ["x", "y"]);
  return mutateNodes(params, "move_nodes", (node) => {
    requireMixin(node, "x", "position");
    if (params.x != null) node.x = Number(params.x);
    if (params.y != null) node.y = Number(params.y);
    return { x: node.x, y: node.y };
  });
}

async function resizeNodes(params: Record<string, unknown>) {
  requireOneOf(params, ["width", "height"]);
  return mutateNodes(params, "resize_nodes", (node) => {
    if (typeof node.resize !== "function") throw new Error("Node does not support resize.");
    node.resize(Number(params.width ?? node.width), Number(params.height ?? node.height));
    return { width: node.width, height: node.height };
  });
}

async function renameNode(params: Record<string, unknown>) {
  const node = await requireNode(String(params.nodeId || getNodeIds(params)[0]));
  node.name = String(params.name || "");
  selectAndCommit([node as SceneNode]);
  return serializeNode(node, 0, "compact");
}

async function cloneNode(params: Record<string, unknown>) {
  const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
  if (typeof (node as AnyNode).clone !== "function") throw new Error("Node does not support clone.");
  const clone = (node as AnyNode).clone() as SceneNode;
  if (params.x != null && "x" in clone) (clone as AnyNode).x = Number(params.x);
  if (params.y != null && "y" in clone) (clone as AnyNode).y = Number(params.y);
  if (params.parentId) {
    const parent = await getParentNode(params.parentId);
    parent.appendChild(clone);
  }
  selectAndCommit([clone], true);
  return serializeNode(clone, 1, "compact");
}

async function setOpacity(params: Record<string, unknown>) {
  return mutateNodes(params, "set_opacity", (node) => {
    requireMixin(node, "opacity", "opacity");
    node.opacity = clamp(Number(params.opacity), 0, 1);
    return { opacity: node.opacity };
  });
}

async function setCornerRadius(params: Record<string, unknown>) {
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

async function setAutoLayout(params: Record<string, unknown>) {
  const nodes = await requireSceneNodes(getNodeIds(params));
  for (const node of nodes) {
    if (!("layoutMode" in node)) throw new Error(`Node ${node.id} does not support auto layout.`);
    checkAutoLayout(params, String((node as AnyNode).layoutMode));
  }
  for (const node of nodes) applyAutoLayout(node as AnyNode, params);
  selectAndCommit(nodes);
  const results = await Promise.all(nodes.map((node) => serializeNode(node, 0, "full")));
  return results.length === 1 ? results[0] : { count: results.length, results };
}

async function deleteNodes(params: Record<string, unknown>) {
  const nodes = await requireSceneNodes(getNodeIds(params));
  const results = nodes.map((node) => ({ nodeId: node.id, nodeName: node.name, removed: true }));
  // A node inside another deleted node is already gone.
  for (const node of nodes) if (!node.removed) node.remove();
  figma.commitUndo();
  return { count: results.length, results };
}

async function setVisible(params: Record<string, unknown>) {
  return mutateNodes(params, "set_visible", (node) => {
    requireMixin(node, "visible", "visibility");
    node.visible = Boolean(params.visible);
    return { visible: node.visible };
  });
}

async function setLocked(params: Record<string, unknown>, locked: boolean) {
  return mutateNodes(params, locked ? "lock_nodes" : "unlock_nodes", (node) => {
    requireMixin(node, "locked", "locking");
    node.locked = locked;
    return { locked: node.locked };
  });
}

async function rotateNodes(params: Record<string, unknown>) {
  return mutateNodes(params, "rotate_nodes", (node) => {
    requireMixin(node, "rotation", "rotation");
    node.rotation = Number(params.rotation ?? 0);
    return { rotation: node.rotation };
  });
}

async function reorderNodes(params: Record<string, unknown>) {
  const order = String(params.order || "bringToFront");
  return mutateNodes(params, "reorder_nodes", (node) => {
    const parent = node.parent as AnyNode | null;
    if (!parent || !("children" in parent) || typeof parent.insertChild !== "function") throw new Error("Node has no reorderable parent.");
    const indexNow = () => (parent.children as AnyNode[]).findIndex((child) => child.id === node.id);
    const last = parent.children.length - 1;
    const currentIndex = indexNow();
    const targetIndex = order === "sendToBack" ? 0
      : order === "bringForward" ? Math.min(currentIndex + 1, last)
        : order === "sendBackward" ? Math.max(currentIndex - 1, 0)
          : last;
    if (targetIndex === last) parent.appendChild(node);
    else {
      parent.insertChild(targetIndex, node);
      // insertChild may count the node's old position; going forward that lands one place short.
      if (indexNow() < targetIndex) parent.insertChild(targetIndex + 1, node);
    }
    return { order, index: indexNow() };
  });
}

async function setBlendMode(params: Record<string, unknown>) {
  return mutateNodes(params, "set_blend_mode", (node) => {
    requireMixin(node, "blendMode", "blend mode");
    node.blendMode = String(params.blendMode || "NORMAL") as any;
    return { blendMode: node.blendMode };
  });
}

async function setConstraints(params: Record<string, unknown>) {
  requireOneOf(params, ["horizontal", "vertical"]);
  return mutateNodes(params, "set_constraints", (node) => {
    requireMixin(node, "constraints", "constraints");
    node.constraints = {
      horizontal: String(params.horizontal || node.constraints.horizontal || "MIN") as any,
      vertical: String(params.vertical || node.constraints.vertical || "MIN") as any
    };
    return { constraints: node.constraints };
  });
}

async function measureSpacing(params: Record<string, unknown>) {
  const nodes = await getNodesForMeasurement(params);
  const items = nodes.map((node) => {
    const bounds = requireBounds(node);
    return {
      nodeId: node.id,
      nodeName: node.name,
      type: node.type,
      hidden: isHidden(node) || undefined,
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
    pairs: params.includeOverlaps === false ? pairs.map(({ overlaps, ...pair }) => pair) : pairs
  };
}

async function alignDistribute(params: Record<string, unknown>) {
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
      // x and y are relative to each node's own parent: move by the difference, do not assign page coordinates.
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
      const span = (last[axis] + last[size]) - first[axis];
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
    align: align || undefined,
    distribute: distribute || undefined,
    spacing: params.spacing,
    nodes: nodes.map((node) => ({ nodeId: node.id, nodeName: node.name, bounds: getBounds(node) }))
  };
}

function moveBy(node: SceneNode, axis: "x" | "y", distance: number) {
  if (distance !== 0) node[axis] += distance;
}

async function setLayoutGrid(params: Record<string, unknown>) {
  const nodes = await getNodesFromParamsOrSelection(params);
  if (nodes.length === 0) throw new Error("nodeId or current selection is required.");
  for (const node of nodes) {
    if (!("layoutGrids" in node)) throw new Error(`Node ${node.id} does not support layout grids.`);
  }
  const grid = parseLayoutGrid({ ...params, offset: params.offset ?? params.margin });
  for (const node of nodes) (node as AnyNode).layoutGrids = [grid];
  selectAndCommit(nodes);
  const results = nodes.map((node) => ({ nodeId: node.id, nodeName: node.name, layoutGrids: (node as AnyNode).layoutGrids }));
  return results.length === 1 ? results[0] : { count: results.length, results };
}

async function reparentNodes(params: Record<string, unknown>) {
  const parent = await getParentNode(params.parentId);
  return mutateNodes(params, "reparent_nodes", (node) => {
    parent.appendChild(node);
    return { parentId: parent.id };
  }, false);
}

async function batchRenameNodes(params: Record<string, unknown>) {
  const nodes = await requireSceneNodes(getNodeIds(params));
  const pattern = String(params.pattern || "");
  const replacement = String(params.replacement || "");
  const prefix = String(params.prefix || "");
  const suffix = String(params.suffix || "");
  const start = Number(params.start ?? 1);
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

async function findReplaceText(params: Record<string, unknown>) {
  const root = params.nodeId ? await requireNode(String(params.nodeId)) : figma.currentPage;
  const find = String(params.find || params.query || "");
  const replace = String(params.replace || params.replacement || "");
  if (!find) throw new Error("find is required.");
  const matcher = params.regex === true ? new RegExp(find, "g") : null;
  const results: unknown[] = [];
  const errors: unknown[] = [];
  await walk(root, async (node) => {
    if (node.type !== "TEXT") return;
    const text = node as TextNode;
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
  return { count: results.length, results, ...(errors.length > 0 ? { errors } : {}) };
}

type TextEdit = { start: number; end: number; text: string };

function findEdits(original: string, find: string, matcher: RegExp | null, replace: string): TextEdit[] {
  const edits: TextEdit[] = [];
  if (matcher) {
    original.replace(matcher, (...args: any[]) => {
      const groups = typeof args[args.length - 1] === "object" ? args.pop() : undefined;
      const start = args[args.length - 2] as number;
      const match = args[0] as string;
      edits.push({ start, end: start + match.length, text: expandReplacement(replace, original, start, args.slice(0, -2), groups) });
      return match;
    });
    return edits;
  }
  for (let at = original.indexOf(find); at >= 0; at = original.indexOf(find, at + find.length)) edits.push({ start: at, end: at + find.length, text: replace });
  return edits;
}

/** The $ patterns of String.prototype.replace. */
function expandReplacement(template: string, original: string, start: number, captures: Array<string | undefined>, groups?: Record<string, string | undefined>) {
  return template.replace(/\$(?:([$&`'])|(\d{1,2})|<([^>]*)>)/g, (token, symbol, digits, name) => {
    const match = captures[0] as string;
    if (symbol === "$") return "$";
    if (symbol === "&") return match;
    if (symbol === "`") return original.slice(0, start);
    if (symbol === "'") return original.slice(start + match.length);
    if (name !== undefined) return groups ? groups[name] ?? "" : token;
    const isGroup = (value: number) => value >= 1 && value < captures.length;
    if (isGroup(Number(digits))) return captures[Number(digits)] ?? "";
    // "$12" with fewer than 12 groups means group 1 followed by "2".
    if (digits.length === 2 && isGroup(Number(digits[0]))) return (captures[Number(digits[0])] ?? "") + digits[1];
    return token;
  });
}

function applyEdits(original: string, edits: TextEdit[]) {
  let out = "";
  let at = 0;
  for (const edit of edits) {
    out += original.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + original.slice(at);
}

/** Edits only the matched ranges, so the styles of the rest of the text (bold parts, colors, links) stay. */
function replaceRanges(text: TextNode, edits: TextEdit[], next: string) {
  if (typeof text.insertCharacters !== "function" || typeof text.deleteCharacters !== "function") {
    text.characters = next;
    return;
  }
  for (const edit of [...edits].reverse()) {
    // Inserted after the match first, so the new text takes the style of the match's last character.
    if (edit.text) text.insertCharacters(edit.end, edit.text, edit.end > 0 ? "BEFORE" : "AFTER");
    if (edit.end > edit.start) text.deleteCharacters(edit.start, edit.end);
  }
}

async function setEffects(params: Record<string, unknown>) {
  if (!Array.isArray(params.effects)) throw new Error("effects is required; pass [] to remove all effects.");
  const effects = parseEffects(params.effects);
  return mutateNodes(params, "set_effects", (node) => {
    requireMixin(node, "effects", "effects");
    node.effects = effects;
    return { effects: node.effects };
  });
}

async function createPaintStyle(params: Record<string, unknown>) {
  const style = figma.createPaintStyle();
  style.name = String(params.name || "Paint Style");
  style.paints = [makeSolidPaint(String(params.color || params.fillColor || "#18A0FB"), numberOrUndefined(params.opacity))];
  if (params.description) style.description = String(params.description);
  return serializeStyle(style);
}

async function createTextStyle(params: Record<string, unknown>) {
  const fontName = await loadRequestedFont(params);
  const style = figma.createTextStyle();
  style.name = String(params.name || "Text Style");
  style.fontName = fontName;
  if (params.fontSize != null) style.fontSize = Number(params.fontSize);
  if (params.lineHeight != null) style.lineHeight = { unit: "PIXELS", value: Number(params.lineHeight) };
  if (params.description) style.description = String(params.description);
  return serializeStyle(style);
}

async function createEffectStyle(params: Record<string, unknown>) {
  const style = figma.createEffectStyle();
  style.name = String(params.name || "Effect Style");
  style.effects = parseEffects(params.effects);
  if (params.description) style.description = String(params.description);
  return serializeStyle(style);
}

async function createGridStyle(params: Record<string, unknown>) {
  const style = figma.createGridStyle();
  style.name = String(params.name || "Grid Style");
  style.layoutGrids = [parseLayoutGrid(params)];
  if (params.description) style.description = String(params.description);
  return serializeStyle(style);
}

async function updatePaintStyle(params: Record<string, unknown>) {
  const style = await findStyle(params, ["PAINT"]) as PaintStyle | undefined;
  if (!style) throw new Error("Paint style not found.");
  const color = params.color || params.fillColor;
  const opacity = numberOrUndefined(params.opacity);
  if (!color && opacity === undefined && !params.name) throw new Error("Nothing to update: give name, color or opacity.");
  // Only what was asked for: a rename must not touch the paints.
  const paints = color ? [makeSolidPaint(String(color), opacity)]
    : opacity !== undefined ? style.paints.map((paint) => ({ ...paint, opacity }))
      : undefined;
  if (params.name) style.name = String(params.name);
  if (paints) style.paints = paints;
  return serializeStyle(style);
}

async function deleteStyle(params: Record<string, unknown>) {
  const style = await findStyle(params);
  if (!style || typeof (style as AnyNode).remove !== "function") throw new Error("Style not found.");
  const result = serializeStyle(style);
  (style as AnyNode).remove();
  return { deleted: true, style: result };
}

const STYLE_TARGETS: Record<string, { type: string; field: string }> = {
  paint: { type: "PAINT", field: "fillStyleId" },
  fill: { type: "PAINT", field: "fillStyleId" },
  stroke: { type: "PAINT", field: "strokeStyleId" },
  text: { type: "TEXT", field: "textStyleId" },
  effect: { type: "EFFECT", field: "effectStyleId" },
  grid: { type: "GRID", field: "gridStyleId" }
};

async function applyStyleToNode(params: Record<string, unknown>) {
  const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
  const requested = params.styleType ? String(params.styleType).toLowerCase() : undefined;
  if (requested && !STYLE_TARGETS[requested]) throw new Error(`Unsupported styleType: ${requested}. Use one of: ${Object.keys(STYLE_TARGETS).join(", ")}.`);
  const style = await findStyle(params, requested ? [STYLE_TARGETS[requested].type] : undefined);
  if (!style) throw new Error("Style not found.");
  const { field } = STYLE_TARGETS[requested || inferStyleType(style)];
  if (style.type === "TEXT") await figma.loadFontAsync(style.fontName);
  // With documentAccess "dynamic-page" these ids are read-only and have an async setter.
  const setter = (node as AnyNode)[`set${field[0].toUpperCase()}${field.slice(1)}Async`];
  if (typeof setter !== "function") throw new Error(`Node ${node.id} (${node.type}) does not support ${field}.`);
  await setter.call(node, style.id);
  selectAndCommit([node]);
  return serializeNode(node, 0, "full");
}

async function bindVariableToNode(params: Record<string, unknown>) {
  const api = getVariablesApi();
  if (!api) throw new Error("Variables API is not available in this Figma runtime.");
  const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
  const variable = await getVariable(String(params.variableId || params.variableName || ""));
  const field = String(params.field || params.property || "fills");
  const anyNode = node as AnyNode;
  if (field === "fills" || field === "strokes") {
    // Paints are bound one by one, not through setBoundVariable.
    requireMixin(anyNode, field, field);
    if (variable.resolvedType !== "COLOR") throw new Error(`${field} needs a COLOR variable; "${variable.name}" is ${variable.resolvedType}.`);
    if (isMixed(anyNode[field])) throw new Error(`Parts of this text have different ${field}; bind them in Figma.`);
    const paints: any[] = [...anyNode[field]];
    const solid = paints.map((paint) => paint.type).lastIndexOf("SOLID"); // the topmost one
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

async function createVariableCollection(params: Record<string, unknown>) {
  const api = requireVariablesApi();
  const collection = api.createVariableCollection(String(params.name || "Collection"));
  return serializeVariableCollection(collection);
}

async function addVariableMode(params: Record<string, unknown>) {
  const collection = await getVariableCollection(String(params.collectionId || params.collectionName || ""));
  const modeId = collection.addMode(String(params.modeName || params.name || "Mode"));
  return serializeVariableCollection(collection, modeId);
}

async function createVariable(params: Record<string, unknown>) {
  const api = requireVariablesApi();
  const collection = await getVariableCollection(String(params.collectionId || params.collectionName || ""));
  const type = String(params.resolvedType || params.type || "COLOR").toUpperCase();
  const variable = api.createVariable(String(params.name || "Variable"), collection, (type === "NUMBER" ? "FLOAT" : type) as any);
  return serializeVariable(variable);
}

async function setVariableValue(params: Record<string, unknown>) {
  const collectionRef = String(params.collectionId || params.collectionName || "");
  const named = collectionRef ? await getVariableCollection(collectionRef) : undefined;
  const variable = await getVariable(String(params.variableId || params.variableName || ""), named?.id);
  // Modes belong to the variable's own collection.
  const collection = named || await getVariableCollection(variable.variableCollectionId);
  const modeRef = String(params.modeId || params.modeName || collection.defaultModeId);
  const mode = collection.modes.find((item: any) => item.modeId === modeRef) || collection.modes.find((item: any) => item.name === modeRef);
  if (!mode) throw new Error(`Mode "${modeRef}" not found in "${collection.name}". Modes: ${collection.modes.map((item: any) => `${item.name} (${item.modeId})`).join(", ")}`);
  variable.setValueForMode(mode.modeId, parseVariableValue(params.value, variable.resolvedType));
  return serializeVariable(variable);
}

async function deleteVariable(params: Record<string, unknown>) {
  const variable = await getVariable(String(params.variableId || params.variableName || ""));
  const result = serializeVariable(variable);
  variable.remove();
  return { deleted: true, variable: result };
}

async function navigateToPage(params: Record<string, unknown>) {
  const page = findPage(params);
  await setCurrentPage(page);
  return { id: page.id, name: page.name };
}

async function addPage(params: Record<string, unknown>) {
  const page = figma.createPage();
  page.name = String(params.name || "New Page");
  if (params.setCurrent !== false) await setCurrentPage(page);
  return { id: page.id, name: page.name };
}

async function deletePage(params: Record<string, unknown>) {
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

async function renamePage(params: Record<string, unknown>) {
  const page = findPage(params);
  page.name = String(params.newName || params.name || "");
  return { id: page.id, name: page.name };
}

async function groupNodes(params: Record<string, unknown>) {
  const nodes = await requireSceneNodes(getNodeIds(params));
  if (nodes.length < 2) throw new Error("At least two nodes are required.");
  const parent = params.parentId ? await getParentNode(params.parentId) : nodes[0].parent as ChildrenMixin;
  const group = figma.group(nodes, parent);
  if (params.name) group.name = String(params.name);
  selectAndCommit([group], true);
  return serializeNode(group, 1, "compact");
}

async function ungroupNodes(params: Record<string, unknown>) {
  const nodes = await requireSceneNodes(getNodeIds(params));
  for (const node of nodes) if (node.type !== "GROUP") throw new Error(`Node ${node.id} is not a GROUP.`);
  const results = [];
  for (const node of nodes) {
    const children = figma.ungroup(node as GroupNode);
    results.push({ groupId: node.id, children: children.map((child) => ({ id: child.id, name: child.name, type: child.type })) });
  }
  figma.commitUndo();
  return { results };
}

async function createComponentSet(params: Record<string, unknown>) {
  const nodes = await requireSceneNodes(getNodeIds(params));
  if (nodes.length < 2) throw new Error("At least two component nodes are required.");
  if (typeof (figma as any).combineAsVariants !== "function") throw new Error("This Figma runtime does not support combineAsVariants.");
  for (const node of nodes) {
    if (node.type !== "COMPONENT") throw new Error(`Node ${node.id} is ${node.type}, not COMPONENT.`);
  }
  const parent = nodes[0].parent as BaseNode & ChildrenMixin;
  if (!parent || !("appendChild" in parent)) throw new Error("Component nodes must have a common parent.");
  for (const node of nodes) {
    if (node.parent !== parent) throw new Error("All component nodes must share the same parent.");
  }
  const componentSet = (figma as any).combineAsVariants(nodes as ComponentNode[], parent) as ComponentSetNode;
  if (params.name) componentSet.name = String(params.name);
  selectAndCommit([componentSet], true);
  return serializeNode(componentSet, 1, "compact");
}

async function swapComponent(params: Record<string, unknown>) {
  const instance = await requireSceneNode(String(params.nodeId || params.instanceId || getNodeIds(params)[0]));
  if (instance.type !== "INSTANCE") throw new Error("nodeId must point to an INSTANCE.");
  const component = await requireSceneNode(String(params.componentId));
  if (component.type !== "COMPONENT" && component.type !== "COMPONENT_SET") throw new Error("componentId must point to a component.");
  // Figma only accepts a component; for a set, use its default variant.
  (instance as InstanceNode).swapComponent(component.type === "COMPONENT_SET" ? component.defaultVariant : component);
  selectAndCommit([instance]);
  return serializeNode(instance, 1, "compact");
}

async function detachInstance(params: Record<string, unknown>) {
  const instance = await requireSceneNode(String(params.nodeId || params.instanceId || getNodeIds(params)[0]));
  if (instance.type !== "INSTANCE") throw new Error("nodeId must point to an INSTANCE.");
  const node = (instance as InstanceNode).detachInstance();
  selectAndCommit([node], true);
  return serializeNode(node, 1, "compact");
}

async function setReactions(params: Record<string, unknown>) {
  const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
  if (!("reactions" in node)) throw new Error("Node does not support prototype reactions.");
  if (!Array.isArray(params.reactions)) throw new Error("reactions is required; use figma_remove_reactions to remove them.");
  await (node as AnyNode).setReactionsAsync(params.reactions);
  selectAndCommit([node]);
  return { nodeId: node.id, reactions: (node as AnyNode).reactions };
}

async function removeReactions(params: Record<string, unknown>) {
  const node = await requireSceneNode(String(params.nodeId || getNodeIds(params)[0]));
  if (!("reactions" in node)) throw new Error("Node does not support prototype reactions.");
  await (node as AnyNode).setReactionsAsync([]);
  selectAndCommit([node]);
  return { nodeId: node.id, reactions: [] };
}

async function getScreenshot(params: Record<string, unknown>) {
  const nodeIds = getNodeIds(params);
  const found = nodeIds.length > 0 ? await readEach(nodeIds, requireSceneNode)
    : figma.currentPage.selection.length > 0 ? [...figma.currentPage.selection] : [figma.currentPage];
  const format = String(params.format || "PNG").toUpperCase() as "PNG" | "JPG" | "SVG" | "PDF";
  const scale = Number(params.scale || 1);
  const missing = (item: (typeof found)[number]): item is { nodeId: string; error: string } => !("id" in item);
  const exported = await exportNodes(found.filter((item) => !missing(item)), format, scale, bytesToBase64);
  // Same order as requested; a node that could not be read keeps its place as an error.
  return { exports: found.map((item) => (missing(item) ? { ...item, format } : exported.shift())) };
}

async function exportFramesToPdf(params: Record<string, unknown>) {
  return getScreenshot({ ...params, format: "PDF" });
}

async function generateDiagram(params: Record<string, unknown>) {
  const parent = await getParentNode(params.parentId);
  const specs = Array.isArray(params.nodes) ? params.nodes as Record<string, unknown>[] : [];
  const edges = Array.isArray(params.edges) ? params.edges as Record<string, unknown>[] : [];
  if (specs.length === 0) throw new Error("nodes must be a non-empty array.");
  // Checked before anything is drawn, so a bad request leaves no half-finished diagram behind.
  const ids = new Set(specs.map((spec) => String(spec.id || "")));
  if (ids.has("")) throw new Error("Each diagram node requires an id.");
  for (const edge of edges) {
    if (!ids.has(String(edge.from)) || !ids.has(String(edge.to))) throw new Error(`Diagram edge references an unknown node: ${String(edge.from)} -> ${String(edge.to)}`);
  }

  const maxX = Math.max(...specs.map((item) => Number(item.x ?? 0) + Number(item.width ?? 180)));
  const maxY = Math.max(...specs.map((item) => Number(item.y ?? 0) + Number(item.height ?? 72)));
  const frame = figma.createFrame();
  frame.name = String(params.name || "Diagram");
  frame.x = Number(params.x ?? 0);
  frame.y = Number(params.y ?? 0);
  frame.resize(Number(params.width ?? Math.max(640, maxX + 80)), Number(params.height ?? Math.max(360, maxY + 80)));
  frame.fills = [makeSolidPaint(String(params.backgroundColor || "#FFFFFF"))];
  parent.appendChild(frame);

  const createdNodes: SceneNode[] = [frame];
  const nodeMap: Record<string, { boxId: string; labelId: string; x: number; y: number; width: number; height: number }> = {};
  for (const spec of specs) {
    const id = String(spec.id || "");
    const label = String(spec.label || id);
    const width = Number(spec.width ?? 180);
    const height = Number(spec.height ?? 72);
    const box = figma.createFrame();
    box.name = `Node: ${label}`;
    box.x = Number(spec.x ?? 0);
    box.y = Number(spec.y ?? 0);
    box.resize(width, height);
    box.fills = [makeSolidPaint(String(spec.fillColor || "#F8FAFC"))];
    box.strokes = [makeSolidPaint(String(spec.strokeColor || "#CBD5E1"))];
    box.strokeWeight = Number(spec.strokeWeight ?? 1);
    box.cornerRadius = Number(spec.cornerRadius ?? 8);
    frame.appendChild(box);

    const text = await makeTextNode({
      text: label,
      name: `Label: ${label}`,
      x: 12,
      y: Math.max(8, height / 2 - 10),
      width: Math.max(1, width - 24),
      fontSize: Number(spec.fontSize ?? 14),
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
    // Figma's rotation is counterclockwise while y grows downwards, hence the minus.
    line.rotation = -Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI;
    line.strokes = [makeSolidPaint(String(edge.color || "#64748B"))];
    line.strokeWeight = Number(edge.strokeWeight ?? 2);
    frame.appendChild(line);
    const result: Record<string, unknown> = { from: edge.from, to: edge.to, lineId: line.id };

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

async function generateScreen(params: Record<string, unknown>) {
  const elements = Array.isArray(params.elements) ? params.elements as Record<string, unknown>[] : [];
  if (elements.length === 0) throw new Error("elements must be a non-empty array.");

  let screen: FrameNode;
  if (params.screenKey && params.parentId) {
    const existing = await requireSceneNode(String(params.parentId));
    if (!("appendChild" in existing) || typeof (existing as AnyNode).resize !== "function") throw new Error("screenKey must resolve to a frame-like node.");
    screen = existing as FrameNode;
    if (params.name) screen.name = String(params.name);
    if (params.width != null || params.height != null) screen.resize(Number(params.width ?? screen.width), Number(params.height ?? screen.height));
    if (params.backgroundColor) screen.fills = [makeSolidPaint(String(params.backgroundColor))];
  } else {
    const parent = await getParentNode(params.parentId);
    screen = figma.createFrame();
    screen.name = String(params.name || "Generated Screen");
    screen.x = Number(params.x ?? 0);
    screen.y = Number(params.y ?? 0);
    screen.resize(Number(params.width ?? 1440), Number(params.height ?? 1024));
    screen.fills = [makeSolidPaint(String(params.backgroundColor || "#FFFFFF"))];
    parent.appendChild(screen);
  }

  const created: Array<{ key?: string; id: string; name: string; type: string }> = [];
  for (const element of elements) {
    const node = await createGeneratedElement(screen, element);
    created.push({
      key: element.key ? String(element.key) : element.id ? String(element.id) : undefined,
      id: node.id,
      name: node.name,
      type: node.type
    });
  }

  selectAndCommit([screen], true);
  return { screen: await serializeNode(screen, 1, "compact"), created };
}

async function requireNode(nodeId: string) {
  const id = normalizeNodeId(nodeId);
  let node: BaseNode | null;
  setActivity({ stage: "reading node (Figma loads its page if needed)", nodeId: id });
  try {
    // An id Figma does not have in memory needs its server connection (see pages.ts).
    node = await withLoadRetry(() => figma.getNodeByIdAsync(id), {
      onRetry: (attempt) => setActivity({ stage: "reading node (page load retry)", nodeId: id, attempt: attempt + 1 })
    });
  } catch (error) {
    if (!(error instanceof FigmaLoadTimeoutError)) throw error;
    recordLoadFailure({ nodeId: id, attempts: error.attempts, elapsedMs: error.elapsedMs, error: error.original });
    throw new FigmaLoadTimeoutError(loadTimeoutMessage({ nodeId: id }, error.attempts, error.elapsedMs, error.offline), error.attempts, error.elapsedMs, error.original);
  }
  if (!node) throw new Error(`Node not found: ${nodeId}`);
  if (node.type === "PAGE") await ensurePageLoaded(node as any);
  return node;
}

async function requireSceneNode(nodeId: string) {
  const node = await requireNode(nodeId);
  if (!("remove" in node)) throw new Error(`Node ${nodeId} is not a scene node.`);
  return node as SceneNode;
}

async function requireSceneNodes(nodeIds: string[]) {
  if (nodeIds.length === 0) throw new Error("nodeId or nodeIds is required.");
  return Promise.all(nodeIds.map(requireSceneNode));
}

/** nodeId and nodeIds together, without duplicates. */
function getNodeIds(params: Record<string, unknown>) {
  const ids = Array.isArray(params.nodeIds) ? params.nodeIds.map((id) => normalizeNodeId(String(id))) : [];
  if (typeof params.nodeId === "string" && params.nodeId) ids.unshift(normalizeNodeId(params.nodeId));
  return Array.from(new Set(ids));
}

type SearchReport = Partial<Omit<PageSearchReport, "reason" | "truncated">> & {
  truncated: boolean;
  reason?: PageSearchReport["reason"] | "nodeError";
  /** The one page a search without nodeId, pageIds or scope looked at. */
  searched?: { scope: "page"; id: string; name: string };
  errors?: Array<{ nodeId: string; error: string }>;
};

/**
 * Runs visit on the search roots: nodeId/nodeIds → those nodes; scope "document" → every page
 * (or pageIds), loaded and searched one at a time; otherwise the current page. visit reports
 * done once it has enough results, and more if it left matches out. truncated says whether the
 * result is incomplete, reason why.
 */
async function runSearch(
  params: Record<string, unknown>,
  command: string,
  visit: (root: BaseNode) => Promise<VisitResult> | VisitResult
): Promise<SearchReport> {
  const nodeIds = getNodeIds(params);
  const pageIds = Array.isArray(params.pageIds) ? Array.from(new Set(params.pageIds.map((id) => normalizeNodeId(String(id))))) : null;
  if (nodeIds.length > 0) {
    if (pageIds) throw new Error("Give nodeId/nodeIds or pageIds, not both.");
    const report: SearchReport = { truncated: false };
    const failures: unknown[] = [];
    for (const nodeId of nodeIds) {
      let root: BaseNode;
      try {
        root = await requireNode(nodeId);
      } catch (error) {
        failures.push(error);
        report.errors = [...(report.errors || []), { nodeId, error: errorText(error) }];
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
    const timeBudgetMs = params.timeBudgetMs == null ? undefined : clamp(Number(params.timeBudgetMs), 1000, 600000);
    const report = await searchPages(pages as any, (page) => visit(page as unknown as BaseNode), { timeBudgetMs, command });
    for (const id of pageIds || []) {
      if (pages.some((page) => page.id === id)) continue;
      report.skippedPages.push({ id, reason: "page not found" });
      report.truncated = true;
      report.reason = report.reason ?? "pageNotFound";
    }
    return report;
  }
  markPageLoaded(figma.currentPage.id);
  const { more } = visitOutcome(await visit(figma.currentPage));
  // Without this, "nothing found" on the open page reads like "not in this file".
  const searched = { scope: "page" as const, id: figma.currentPage.id, name: figma.currentPage.name };
  return more ? { searched, truncated: true, reason: "limit" } : { searched, truncated: false };
}

function pageOf(node: BaseNode): PageNode | undefined {
  for (let current: BaseNode | null = node; current; current = current.parent) if (current.type === "PAGE") return current as PageNode;
  return undefined;
}

const NODE_TYPES = new Set([
  "BOOLEAN_OPERATION", "CODE_BLOCK", "COMPONENT", "COMPONENT_SET", "CONNECTOR", "ELLIPSE", "EMBED", "FRAME", "GROUP", "HIGHLIGHT",
  "INSTANCE", "INTERACTIVE_SLIDE_ELEMENT", "LINE", "LINK_UNFURL", "MEDIA", "POLYGON", "RECTANGLE", "SECTION", "SHAPE_WITH_TEXT",
  "SLICE", "SLIDE", "SLIDE_GRID", "SLIDE_ROW", "SLOT", "STAMP", "STAR", "STICKY", "TABLE", "TABLE_CELL", "TEXT", "TEXT_PATH",
  "TRANSFORM_GROUP", "VECTOR", "WASHI_TAPE", "WIDGET"
]);

/** Node types in Figma's spelling ("frame" → FRAME). An unknown type is an error, not an empty result. */
function nodeTypes(value: unknown) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const types = value.map((type) => String(type).trim().toUpperCase());
  const unknown = types.filter((type) => !NODE_TYPES.has(type));
  if (unknown.length > 0) throw new Error(`Unknown node type: ${unknown.join(", ")}. Known types: ${Array.from(NODE_TYPES).join(", ")}.`);
  return new Set(types);
}

async function getParentNode(parentId: unknown) {
  if (!parentId) return figma.currentPage;
  const parent = await requireNode(String(parentId));
  if (!("appendChild" in parent)) throw new Error(`Node ${String(parentId)} cannot contain children.`);
  return parent as BaseNode & ChildrenMixin;
}

async function getNodesFromParamsOrSelection(params: Record<string, unknown>) {
  const nodeIds = getNodeIds(params);
  if (nodeIds.length > 0) return requireSceneNodes(nodeIds);
  return [...figma.currentPage.selection] as SceneNode[];
}

async function getNodesForMeasurement(params: Record<string, unknown>) {
  const nodeIds = getNodeIds(params);
  if (nodeIds.length === 0) {
    if (figma.currentPage.selection.length === 0) throw new Error("Nothing is selected in Figma; pass nodeId or nodeIds.");
    return [...figma.currentPage.selection] as SceneNode[];
  }
  const nodes = await requireSceneNodes(nodeIds);
  // A single node: measure its children.
  if (!Array.isArray(params.nodeIds) && "children" in nodes[0]) return [...(nodes[0] as FrameNode).children] as SceneNode[];
  return nodes;
}

/** Bounds in page coordinates: x and y of the node itself are relative to its parent. */
function requireBounds(node: SceneNode) {
  const bounds = getAbsoluteBounds(node);
  if (!bounds) throw new Error(`Node ${node.id} does not have measurable bounds.`);
  return bounds;
}

function getBoundsUnion(nodes: SceneNode[]) {
  if (nodes.length === 0) return undefined;
  const bounds = nodes.map(requireBounds);
  const minX = Math.min(...bounds.map((box) => box.x));
  const minY = Math.min(...bounds.map((box) => box.y));
  const maxX = Math.max(...bounds.map((box) => box.x + box.width));
  const maxY = Math.max(...bounds.map((box) => box.y + box.height));
  return { x: round(minX), y: round(minY), width: round(maxX - minX), height: round(maxY - minY) };
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

async function makeTextNode(params: Record<string, unknown>) {
  const fontName = await loadRequestedFont(params);
  const text = figma.createText();
  text.fontName = fontName;
  text.fontSize = Number(params.fontSize ?? 16);
  text.characters = String(params.text || "");
  text.name = String(params.name || params.text || "Text");
  text.x = Number(params.x ?? 0);
  text.y = Number(params.y ?? 0);
  if (params.width != null) text.resize(Number(params.width), text.height);
  if (params.textAlignHorizontal) text.textAlignHorizontal = String(params.textAlignHorizontal) as any;
  if (params.textAlignVertical) text.textAlignVertical = String(params.textAlignVertical) as any;
  text.fills = [makeSolidPaint(String(params.fillColor || params.color || "#111827"))];
  return text;
}

async function createGeneratedElement(parent: BaseNode & ChildrenMixin, spec: Record<string, unknown>): Promise<SceneNode> {
  const type = String(spec.type || "frame");
  const name = String(spec.name || spec.label || spec.text || type);
  const x = Number(spec.x ?? 0);
  const y = Number(spec.y ?? 0);
  const width = Number(spec.width ?? (type === "text" ? 240 : 320));
  const height = Number(spec.height ?? (type === "text" ? 32 : 120));

  if (type === "text") {
    const text = await makeTextNode({
      ...spec,
      name,
      text: spec.text || spec.label || name,
      x,
      y,
      width,
      fillColor: spec.fillColor || spec.textColor || "#111827"
    });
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
  frame.cornerRadius = Number(spec.cornerRadius ?? (type === "button" || type === "input" || type === "card" ? 8 : 0));
  frame.fills = [makeSolidPaint(String(spec.fillColor || defaultGeneratedFill(type)))];
  if (type === "input" || type === "card" || spec.strokeColor) {
    frame.strokes = [makeSolidPaint(String(spec.strokeColor || (type === "card" ? "#E5E7EB" : "#CBD5E1")))];
    frame.strokeWeight = Number(spec.strokeWeight ?? 1);
  }
  if (spec.key || spec.id) frame.setPluginData("generatedKey", String(spec.key || spec.id));
  parent.appendChild(frame);

  if (type === "button") {
    const label = await makeTextNode({
      text: String(spec.text || spec.label || name),
      name: `${name} Label`,
      x: 16,
      y: height / 2 - Number(spec.fontSize ?? 14) / 2,
      width: Math.max(1, width - 32),
      fontSize: Number(spec.fontSize ?? 14),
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
      fontSize: Number(spec.fontSize ?? 14),
      fillColor: String(spec.textColor || "#64748B")
    });
    frame.appendChild(placeholder);
  }

  if (Array.isArray(spec.children)) {
    for (const child of spec.children as Record<string, unknown>[]) await createGeneratedElement(frame, child);
  }

  return frame;
}

function defaultGeneratedFill(type: string) {
  if (type === "button") return "#111827";
  if (type === "input" || type === "card" || type === "frame") return "#FFFFFF";
  return "#F8FAFC";
}

function normalizeNodeId(nodeId: string) {
  return nodeId.includes(":") ? nodeId : nodeId.replace(/-/g, ":");
}

function makeSolidPaint(colorInput: string, opacity?: number): SolidPaint {
  const { r, g, b, a } = hexToRgba(colorInput);
  const finalOpacity = opacity == null ? a : opacity;
  return { type: "SOLID", color: { r, g, b }, ...(finalOpacity !== 1 ? { opacity: finalOpacity } : {}) };
}

function hexToRgba(hex: string) {
  const digits = hex.trim().replace(/^#/, "");
  if (!/^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(digits)) throw new Error(`Invalid color "${hex}". Use #rgb, #rgba, #rrggbb or #rrggbbaa.`);
  const full = digits.length <= 4 ? digits.split("").map((char) => char + char).join("") : digits;
  const channel = (index: number) => Number.parseInt(full.slice(index * 2, index * 2 + 2), 16) / 255;
  return { r: channel(0), g: channel(1), b: channel(2), a: full.length === 8 ? channel(3) : 1 };
}

const AUTO_LAYOUT_FIELDS = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "itemSpacing", "primaryAxisAlignItems", "counterAxisAlignItems"];

/** Padding and spacing do nothing without auto layout; say so instead of dropping them. */
function checkAutoLayout(params: Record<string, unknown>, current: string) {
  if (String(params.layoutMode || current) !== "NONE") return;
  const unused = AUTO_LAYOUT_FIELDS.filter((key) => params[key] != null);
  if (unused.length > 0) throw new Error(`${unused.join(", ")} need auto layout: give layoutMode HORIZONTAL or VERTICAL.`);
}

function applyAutoLayout(frame: AnyNode, params: Record<string, unknown>) {
  if (params.layoutMode) frame.layoutMode = params.layoutMode as "NONE" | "HORIZONTAL" | "VERTICAL";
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

/** Loads every font an existing text uses, which Figma needs before an edit. Never swaps in another font. */
async function loadExistingFonts(text: TextNode) {
  const fonts = isMixed(text.fontName) && typeof text.getRangeAllFontNames === "function"
    ? text.getRangeAllFontNames(0, text.characters.length)
    : fontsOf(text);
  if (fonts.length === 0) throw new Error(`Could not read the fonts of text ${text.id}; it was not changed.`);
  for (const fontName of fonts) {
    try {
      await figma.loadFontAsync(fontName);
    } catch {
      throw new Error(`Font "${fontName.family} ${fontName.style}" of text ${text.id} is not available, so the text was not changed. Install the font or change it in Figma first.`);
    }
  }
}

/** The font for new text: Inter Regular unless one was asked for. A requested font that is missing is an error. */
async function loadRequestedFont(params: Record<string, unknown>): Promise<FontName> {
  const fontName = { family: String(params.fontFamily || "Inter"), style: String(params.fontStyle || "Regular") };
  try {
    await figma.loadFontAsync(fontName);
  } catch {
    throw new Error(`Font "${fontName.family} ${fontName.style}" is not available. figma_get_fonts with includeAvailable: true lists the fonts and their exact style names.`);
  }
  return fontName;
}

function serializeStyle(style: any) {
  const field = (name: string, ...defaults: unknown[]) => {
    const value = safe(() => style[name]);
    return value === undefined || value === null || defaults.includes(value) ? undefined : value;
  };
  return {
    id: style.id,
    key: style.key,
    name: style.name,
    type: style.type,
    description: style.description || undefined,
    paints: style.paints ? serializePaints(style.paints) : undefined,
    fontName: style.fontName || undefined,
    fontSize: style.fontSize || undefined,
    lineHeight: field("lineHeight"),
    letterSpacing: field("letterSpacing"),
    textCase: field("textCase", "ORIGINAL"),
    textDecoration: field("textDecoration", "NONE"),
    paragraphSpacing: field("paragraphSpacing", 0),
    paragraphIndent: field("paragraphIndent", 0),
    effects: style.effects || undefined,
    layoutGrids: style.layoutGrids || undefined
  };
}

function serializeVariableCollection(collection: any, addedModeId?: string) {
  return {
    id: collection.id,
    key: collection.key,
    name: collection.name,
    defaultModeId: collection.defaultModeId,
    addedModeId,
    modes: collection.modes
  };
}

function serializeVariable(variable: any) {
  return {
    id: variable.id,
    key: variable.key,
    name: variable.name,
    resolvedType: variable.resolvedType,
    variableCollectionId: variable.variableCollectionId,
    valuesByMode: variable.valuesByMode
  };
}

async function getLocalStyles(kind: "Paint" | "Text" | "Effect" | "Grid") {
  const asyncName = `getLocal${kind}StylesAsync`;
  const syncName = `getLocal${kind}Styles`;
  const anyFigma = figma as any;
  if (typeof anyFigma[asyncName] === "function") return anyFigma[asyncName]();
  if (typeof anyFigma[syncName] === "function") return anyFigma[syncName]();
  return [];
}

/** By id (or key) when one is given, otherwise by name. types limits the search to those style types. */
async function findStyle(params: Record<string, unknown>, types?: string[]): Promise<any> {
  const id = String(params.styleId || params.id || "");
  const name = String(params.styleName || params.name || "");
  const accepts = (style: any) => !types || types.includes(style.type);
  const styles = [
    ...(await getLocalStyles("Paint")),
    ...(await getLocalStyles("Text")),
    ...(await getLocalStyles("Effect")),
    ...(await getLocalStyles("Grid"))
  ].filter(accepts);
  if (id) {
    const local = styles.find((style: any) => style.id === id || style.key === id);
    if (local) return local;
    // Not local: a library style already used in this file.
    const remote = await Promise.resolve(figma.getStyleByIdAsync(id)).catch(() => null);
    return remote && accepts(remote) ? remote : undefined;
  }
  const named = name ? styles.filter((style: any) => style.name === name) : [];
  if (named.length > 1) throw new Error(`${named.length} styles are named "${name}"; pass styleId: ${named.map((style: any) => `${style.id} (${style.type})`).join(", ")}`);
  return named[0];
}

function inferStyleType(style: any) {
  return String(style.type).toLowerCase();
}

function getVariablesApi() {
  return (figma as any).variables;
}

function requireVariablesApi() {
  const api = getVariablesApi();
  if (!api) throw new Error("Variables API is not available in this Figma runtime.");
  return api;
}

async function callMaybeAsync(api: any, methodBase: string) {
  const asyncName = `${methodBase}Async`;
  if (typeof api[asyncName] === "function") return api[asyncName]();
  if (typeof api[methodBase] === "function") return api[methodBase]();
  return [];
}

/** The collection with this id or name. Without one, the file's only collection; never a guess between several. */
async function getVariableCollection(idOrName: string) {
  const api = requireVariablesApi();
  const collections = await callMaybeAsync(api, "getLocalVariableCollections");
  const list = () => collections.map((item: any) => `${item.name} (${item.id})`).join(", ") || "none";
  if (!idOrName) {
    if (collections.length === 1) return collections[0];
    throw new Error(`Give collectionId or collectionName. Collections: ${list()}`);
  }
  const byId = collections.find((item: any) => item.id === idOrName);
  if (byId) return byId;
  const named = collections.filter((item: any) => item.name === idOrName);
  if (named.length === 0) throw new Error(`Variable collection not found: ${idOrName}. Collections: ${list()}`);
  if (named.length > 1) throw new Error(`${named.length} collections are named "${idOrName}"; pass collectionId: ${named.map((item: any) => item.id).join(", ")}`);
  return named[0];
}

async function getVariable(idOrName: string, collectionId?: string) {
  const api = requireVariablesApi();
  if (!idOrName) throw new Error("variableId or variableName is required.");
  const inCollection = (item: any) => !collectionId || item.variableCollectionId === collectionId;
  const variables = await callMaybeAsync(api, "getLocalVariables");
  const byId = variables.find((item: any) => item.id === idOrName)
    || (idOrName.startsWith("VariableID:") && typeof api.getVariableByIdAsync === "function" ? await api.getVariableByIdAsync(idOrName) : null);
  if (byId) {
    if (!inCollection(byId)) throw new Error(`Variable ${idOrName} is not in the given collection.`);
    return byId;
  }
  const named = variables.filter((item: any) => item.name === idOrName && inCollection(item));
  if (named.length === 0) throw new Error(`Variable not found: ${idOrName}`);
  if (named.length > 1) throw new Error(`${named.length} variables are named "${idOrName}"; pass variableId: ${named.map((item: any) => item.id).join(", ")}`);
  return named[0];
}

function parseVariableValue(value: unknown, type: string) {
  if (type === "COLOR" && typeof value === "string") {
    const { r, g, b, a } = hexToRgba(value);
    return { r, g, b, a };
  }
  if (type === "FLOAT" && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  if (type === "BOOLEAN" && (value === "true" || value === "false")) return value === "true";
  return value;
}

/** Accepts hex colors (as the read tools return them) and fills in the fields Figma requires. */
function parseEffects(value: unknown): Effect[] {
  if (!Array.isArray(value)) return [];
  return value.map((effect: Record<string, unknown>) => {
    const out: Record<string, unknown> = { visible: true, ...effect };
    if (typeof out.color === "string") out.color = hexToRgbaPaint(out.color);
    if (out.type === "DROP_SHADOW" || out.type === "INNER_SHADOW") {
      out.offset = out.offset ?? { x: 0, y: 0 };
      out.radius = out.radius ?? 0;
      out.blendMode = out.blendMode ?? "NORMAL";
    }
    return out as unknown as Effect;
  });
}

/** Figma refuses a grid with fields that do not belong to its pattern or alignment, so only those are written. */
function parseLayoutGrid(params: Record<string, unknown>): LayoutGrid {
  const pattern = String(params.pattern || "COLUMNS");
  const grid: Record<string, unknown> = {
    pattern,
    visible: params.visible !== false,
    color: hexToRgbaPaint(String(params.color || "#FF000033"))
  };
  const sectionSize = Number(params.sectionSize || 8);
  if (pattern === "GRID") return { ...grid, sectionSize } as unknown as LayoutGrid;
  const alignment = String(params.alignment || "MIN");
  grid.alignment = alignment;
  grid.gutterSize = Number(params.gutterSize || 0);
  grid.count = Number(params.count || 5);
  if (alignment !== "STRETCH") grid.sectionSize = sectionSize;
  if (alignment !== "CENTER") grid.offset = Number(params.offset || 0);
  return grid as unknown as LayoutGrid;
}

function hexToRgbaPaint(color: string) {
  const { r, g, b, a } = hexToRgba(color);
  return { r, g, b, a };
}

/** By pageId when given, otherwise by name. A name shared by several pages (separators such as "———") is refused. */
function findPage(params: Record<string, unknown>) {
  const pages = figma.root.children;
  if (params.pageId) {
    const pageId = normalizeNodeId(String(params.pageId));
    const page = pages.find((candidate) => candidate.id === pageId);
    if (!page) throw new Error(`Page not found: ${pageId}`);
    return page;
  }
  const pageName = String(params.pageName || params.name || "");
  if (!pageName) throw new Error("pageId or pageName is required.");
  const named = pages.filter((candidate) => candidate.name === pageName);
  if (named.length === 0) throw new Error(`Page not found: ${pageName}`);
  if (named.length > 1) throw new Error(`${named.length} pages are named "${pageName}"; pass pageId: ${named.map((page) => page.id).join(", ")}`);
  return named[0];
}

async function setCurrentPage(page: PageNode) {
  if (typeof (figma as any).setCurrentPageAsync === "function") await (figma as any).setCurrentPageAsync(page);
  else figma.currentPage = page;
}

async function mutateNodes(
  params: Record<string, unknown>,
  type: string,
  mutate: (node: AnyNode) => unknown,
  select = true
) {
  const nodes = await requireSceneNodes(getNodeIds(params));
  const results = [];
  for (const node of nodes) {
    try {
      results.push({ nodeId: node.id, nodeName: node.name, ok: true, ...(mutate(node as AnyNode) as Record<string, unknown>) });
    } catch (error) {
      results.push({ nodeId: node.id, nodeName: node.name, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  // A change that failed everywhere is an error; one that failed on some nodes says on how many.
  const failures = results.filter((result) => !result.ok) as Array<{ nodeId: string; error: string }>;
  if (failures.length === nodes.length) throw new Error(`${type} changed nothing. ${failures.map((item) => `${item.nodeId}: ${item.error}`).join(" | ")}`);
  if (select) selectAndCommit(nodes);
  else figma.commitUndo();
  return { type, count: results.length - failures.length, ...(failures.length > 0 ? { failed: failures.length } : {}), results };
}

function requireOneOf(params: Record<string, unknown>, keys: string[]) {
  if (keys.every((key) => params[key] == null)) throw new Error(`${keys.join(" or ")} is required.`);
}

function requireMixin(node: AnyNode, property: string, label: string) {
  if (!(property in node)) throw new Error(`Node does not support ${label}.`);
}

function setNodePositionAndSize(node: AnyNode, params: Record<string, unknown>, defaultWidth: number, defaultHeight: number) {
  node.x = Number(params.x ?? 0);
  node.y = Number(params.y ?? 0);
  if (typeof node.resize === "function") node.resize(Number(params.width ?? defaultWidth), Number(params.height ?? defaultHeight));
}

/** Selects the changed nodes. Only nodes on the open page can be selected, and the change is already made: selecting never fails it. */
function selectAndCommit(nodes: SceneNode[], zoom = false) {
  const here = nodes.filter((node) => pageOf(node)?.id === figma.currentPage.id);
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

async function walk(node: BaseNode, visitor: (node: BaseNode) => Promise<void>) {
  await visitor(node);
  if ("children" in node) {
    for (const child of node.children) await walk(child, visitor);
  }
}

function parseDetail(value: unknown): DetailLevel {
  return value === "minimal" || value === "compact" || value === "full" ? value : "compact";
}

function clamp(value: number, min: number, max: number) {
  if (Number.isNaN(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function numberOrUndefined(value: unknown) {
  return value == null ? undefined : Number(value);
}

function base64ToBytes(base64: string) {
  const clean = base64.includes(",") ? base64.split(",").pop() || "" : base64;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 8192;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.slice(index, index + chunkSize));
  }
  return btoa(binary);
}
