// Page loading and page-by-page search for documentAccess: "dynamic-page".
//
// Two Figma behaviours drive this module:
// - Reading a node on a page that is not loaded makes Figma load that page first
//   (figma.getNodeByIdAsync, page.loadAsync). Figma gives that load about 10 s and then
//   throws "Unable to establish connection to Figma after 10 seconds. Please check your
//   internet connection." even though nothing is wrong with the connection: a large page
//   simply takes longer. The load is retried here and, if it still fails, reported as
//   what it is.
// - figma.loadAllPagesAsync() on a large file can take longer than the bridge waits, and
//   walking figma.root with an await per node is slow. Document-wide searches therefore
//   load and search one page at a time, stop once the limit is reached, and stop with a
//   partial result once a time budget is spent.

type LooseNode = {
  id: string;
  name?: string;
  type: string;
  children?: readonly LooseNode[];
  findAll?: (callback?: (node: any) => boolean) => any[];
  findAllWithCriteria?: (criteria: { types: string[] }) => any[];
};

export type LoadablePage = LooseNode & { loadAsync?: () => Promise<void> };

export type Activity = {
  stage: string;
  command?: string;
  pageId?: string;
  pageName?: string;
  nodeId?: string;
  attempt?: number;
};

export type LoadFailure = {
  at: string;
  command?: string;
  pageId?: string;
  pageName?: string;
  nodeId?: string;
  attempts: number;
  elapsedMs: number;
  error: string;
};

const FIGMA_LOAD_TIMEOUT = /unable to establish connection to figma/i;

/** True for the error Figma throws when loading page data takes longer than its own limit. */
export function isFigmaLoadTimeout(error: unknown) {
  return FIGMA_LOAD_TIMEOUT.test(error instanceof Error ? error.message : String(error));
}

// ---------------------------------------------------------------------------
// Activity: what the plugin is waiting on right now (sent to the bridge as progress)

let activity: Activity | null = null;
let lastLoadFailure: LoadFailure | null = null;
const loadedPages = new Set<string>();

export function setActivity(next: Activity | null) {
  activity = next ? { ...activity, ...next } : null;
}

export function getActivity() {
  return activity;
}

export function getLastLoadFailure() {
  return lastLoadFailure;
}

export function recordLoadFailure(failure: Omit<LoadFailure, "at">) {
  lastLoadFailure = { at: new Date().toISOString(), ...failure };
}

/** For tests. */
export function resetPageState() {
  activity = null;
  lastLoadFailure = null;
  loadedPages.clear();
}

export function markPageLoaded(pageId: string) {
  loadedPages.add(pageId);
}

export function isPageMarkedLoaded(pageId: string) {
  return loadedPages.has(pageId);
}

// ---------------------------------------------------------------------------
// Retry for Figma's page-load limit

export type RetryOptions = {
  /** Most attempts, the first one included. */
  attempts?: number;
  /** No new attempt starts once this much time has passed. */
  budgetMs?: number;
  /** Pause between attempts. */
  delayMs?: number;
  onRetry?: (attempt: number, error: unknown) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export class FigmaLoadTimeoutError extends Error {
  constructor(message: string, readonly attempts: number, readonly elapsedMs: number, readonly original: string) {
    super(message);
    this.name = "FigmaLoadTimeoutError";
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs fn and retries it while Figma reports its page-load limit. Other errors are thrown
 * at once. After the last attempt the error is a FigmaLoadTimeoutError carrying the
 * attempt count and elapsed time; describe it with loadTimeoutMessage.
 */
export async function withLoadRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 5);
  const budgetMs = options.budgetMs ?? 55000;
  const delayMs = options.delayMs ?? 250;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const start = now();
  let attempt = 0;
  for (;;) {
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
      options.onRetry?.(attempt, error);
      await sleep(delayMs);
    }
  }
}

/** The error text for a page that Figma could not load in time. */
export function loadTimeoutMessage(target: { nodeId?: string; pageId?: string; pageName?: string }, attempts: number, elapsedMs: number) {
  const page = target.pageId ? `page "${target.pageName ?? "?"}" (${target.pageId})` : "the page that holds this node";
  const what = target.nodeId ? `node ${target.nodeId}: Figma could not load ${page}` : `Figma could not load ${page}`;
  const seconds = Math.round(elapsedMs / 1000);
  const tries = attempts === 1 ? "1 attempt" : `${attempts} attempts`;
  const fix = target.pageId
    ? `Open the page in Figma (or call figma_navigate_to_page with pageId ${target.pageId}), then retry.`
    : "Open the page in Figma, or call figma_load_page / figma_navigate_to_page with its pageId, then retry; pass pageId with the request when you know it.";
  return `Page load timed out for ${what}. Figma stops each page load after about 10 s and the page did not finish in ${tries} (${seconds} s). The plugin and the bridge are connected; this is not a network problem. The page is probably very large. ${fix}`;
}

// ---------------------------------------------------------------------------
// Loading pages

export type LoadResult = { id: string; name?: string; alreadyLoaded: boolean; attempts: number; elapsedMs: number };

/** Loads a page once per plugin session (Figma keeps it loaded), retrying Figma's load limit. */
export async function ensurePageLoaded(page: LoadablePage, options: RetryOptions & { command?: string; now?: () => number } = {}): Promise<LoadResult> {
  const now = options.now ?? Date.now;
  if (loadedPages.has(page.id) || typeof page.loadAsync !== "function") {
    return { id: page.id, name: page.name, alreadyLoaded: true, attempts: 0, elapsedMs: 0 };
  }
  const start = now();
  let attempts = 1;
  setActivity({ stage: "loading page", command: options.command, pageId: page.id, pageName: page.name, attempt: 1 });
  try {
    await withLoadRetry(() => (page.loadAsync as () => Promise<void>).call(page), {
      ...options,
      onRetry: (attempt, error) => {
        attempts = attempt + 1;
        setActivity({ stage: "loading page (retry)", pageId: page.id, pageName: page.name, attempt: attempts });
        options.onRetry?.(attempt, error);
      }
    });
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

// ---------------------------------------------------------------------------
// Finding nodes without an await per node

export type Match = { query?: string; types?: Set<string> | null };

function nameMatches(node: LooseNode, query: string | undefined) {
  return !query || String(node.name ?? "").toLowerCase().includes(query);
}

/**
 * Nodes under root (root included unless it is a page or the document) whose name
 * contains query (lower case) and whose type is in types. Uses Figma's native
 * findAllWithCriteria / findAll where available: one call per root instead of one
 * await per node.
 */
export function findMatches(root: LooseNode, match: Match): LooseNode[] {
  const { query, types } = match;
  const accepts = (node: LooseNode) => (!types || types.has(node.type)) && nameMatches(node, query);
  const found: LooseNode[] = [];
  if (root.type !== "PAGE" && root.type !== "DOCUMENT" && accepts(root)) found.push(root);

  let descendants: LooseNode[] | null = null;
  if (types && types.size > 0 && typeof root.findAllWithCriteria === "function") {
    try {
      descendants = root.findAllWithCriteria({ types: Array.from(types) }).filter((node: LooseNode) => nameMatches(node, query));
    } catch {
      descendants = null; // unknown type names: fall back to findAll
    }
  }
  if (!descendants && typeof root.findAll === "function") descendants = root.findAll((node: LooseNode) => accepts(node));
  if (!descendants) {
    descendants = [];
    const stack = [...(root.children ?? [])].reverse();
    while (stack.length > 0) {
      const node = stack.pop() as LooseNode;
      if (accepts(node)) descendants.push(node);
      if (node.children) for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index]);
    }
  }
  return found.concat(descendants);
}

// ---------------------------------------------------------------------------
// Page-by-page document search

export type PageSearchReport = {
  scope: "document";
  searchedPages: Array<{ id: string; name?: string; ms: number }>;
  skippedPages: Array<{ id: string; name?: string; reason: string }>;
  truncated: boolean;
  reason?: "limit" | "timeBudget" | "pageLoad";
  elapsedMs: number;
};

export type PageSearchOptions = {
  /** Stop starting new pages once this much time has passed; the result is partial. */
  timeBudgetMs?: number;
  command?: string;
  now?: () => number;
  load?: (page: LoadablePage) => Promise<unknown>;
};

/**
 * Loads and searches pages one by one. visit returns true when the caller has enough
 * results; the remaining pages are then skipped. A page Figma cannot load is skipped and
 * listed, not fatal.
 */
export async function searchPages(
  pages: readonly LoadablePage[],
  visit: (page: LoadablePage) => Promise<boolean> | boolean,
  options: PageSearchOptions = {}
): Promise<PageSearchReport> {
  const now = options.now ?? Date.now;
  const budget = options.timeBudgetMs ?? 40000;
  const load = options.load ?? ((page: LoadablePage) => ensurePageLoaded(page, { command: options.command }));
  const start = now();
  const report: PageSearchReport = { scope: "document", searchedPages: [], skippedPages: [], truncated: false, elapsedMs: 0 };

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
      report.reason = report.reason ?? "pageLoad";
      report.skippedPages.push({ id: page.id, name: page.name, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }
    setActivity({ stage: "searching page", command: options.command, pageId: page.id, pageName: page.name, attempt: undefined });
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
