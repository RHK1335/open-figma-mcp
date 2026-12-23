// Page loading and page-by-page search for documentAccess: "dynamic-page".
//
// Two Figma behaviours drive this module:
// - Loading a page, and looking up a node id Figma does not have in memory, needs Figma's
//   connection to its servers. Without it Figma waits about 10 s and throws "Unable to
//   establish connection to Figma after 10 seconds. Please check your internet connection."
//   The usual reason is not the network: when the Figma window is covered by other windows
//   or minimized, Figma drops the connection after a few minutes and does not come back
//   until the window is visible again (then within about 10 s). Loaded pages stay readable.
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

const FIGMA_OFFLINE = "Unable to establish connection to Figma";
const FIGMA_LOAD_TIMEOUT = /unable to establish connection to figma/i;

/** True for the error Figma throws when it has no connection to its servers for about 10 s. */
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

// Reported by the plugin window (document.hidden): covered, minimized or behind another tab.
let windowHidden = false;
/** When the window was last seen visible; null if never. */
let visibleAt: number | null = null;
/** When Figma last said it has no connection while its window was hidden. */
let disconnectedAt: number | null = null;

export function setWindowHidden(hidden: boolean, at = Date.now()) {
  if (!hidden || (!windowHidden && visibleAt !== null)) visibleAt = at;
  windowHidden = hidden;
  if (!hidden) disconnectedAt = null;
}

/** A moment of visibility is enough for Figma to reconnect, which takes about 10 s even if the window is hidden again. */
const RECONNECT_MS = 20000;

function staysDisconnected(now: number) {
  return windowHidden && (visibleAt === null || now - visibleAt >= RECONNECT_MS);
}

export function isWindowHidden() {
  return windowHidden;
}

/** For this long after a failed load, further page loads in a hidden window fail at once. */
const DISCONNECTED_MS = 15000;

/** For tests. */
export function resetPageState() {
  activity = null;
  lastLoadFailure = null;
  loadedPages.clear();
  setWindowHidden(false);
  visibleAt = null;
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
  /** Hard limit for all attempts together; an attempt still running then is given up on. */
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

  /** Figma has no connection to its servers (otherwise the load just took too long). */
  get offline() {
    return isFigmaLoadTimeout(this.original);
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs fn and retries it while Figma reports its page-load limit. Other errors are thrown
 * at once. After the last attempt the error is a FigmaLoadTimeoutError carrying the
 * attempt count and elapsed time; describe it with loadTimeoutMessage. In a window that
 * stays hidden Figma does not reconnect, so there is no second attempt. An attempt can take
 * far longer than Figma's nominal 10 s (35 s was seen), so each one is also cut off when the
 * budget ends. That cut alone is not enough: timers can stand still in the plugin while Figma
 * loads (87 s was seen with a 55 s budget), so no attempt is started that
 * would not fit.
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
    const attemptStart = now();
    try {
      return await withinBudget(fn(), budgetMs - (now() - start));
    } catch (error) {
      if (error instanceof BudgetSpentError) throw new FigmaLoadTimeoutError(error.message, attempt, now() - start, error.message);
      if (!isFigmaLoadTimeout(error)) throw error;
      const elapsedMs = now() - start;
      // Another attempt will probably take as long as this one: stop if that would pass the budget.
      const next = now() - attemptStart;
      if (staysDisconnected(attemptStart) || attempt >= attempts || elapsedMs >= budgetMs || elapsedMs + next > budgetMs) {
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

class BudgetSpentError extends Error {}

function withinBudget<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BudgetSpentError("Figma did not answer in time.")), Math.max(0, ms));
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/** The error text for a page or node that Figma could not load. offline: Figma said it has no connection. */
export function loadTimeoutMessage(target: { nodeId?: string; pageId?: string; pageName?: string }, attempts: number, elapsedMs: number, offline: boolean) {
  const page = target.pageId ? `page "${target.pageName ?? "?"}" (${target.pageId})` : "the page that holds it";
  const what = target.nodeId ? `node ${target.nodeId}${target.pageId ? ` on ${page}` : ""}` : page;
  const tries = attempts === 0 ? "not tried again" : `${attempts === 1 ? "1 attempt" : `${attempts} attempts`}, ${Math.round(elapsedMs / 1000)} s`;
  if (!offline) {
    return `Figma did not finish loading ${what} in time (${tries}). The page may be very large; Figma keeps loading in the background, so retry, or open the page in Figma first.${windowHidden ? " The Figma window is hidden, which can stop page loads: bring it to the front." : ""}`;
  }
  const cause = windowHidden
    ? "The Figma window is covered by other windows, minimized or showing another tab; Figma drops its connection then. Bring that window to the front, wait about 10 seconds and retry."
    : "Its window was hidden until recently or the internet connection is down. Keep the Figma window visible and retry in about 10 seconds.";
  const limits = target.nodeId ? " The node id may also not exist: Figma cannot check that without the connection." : "";
  return `Cannot read ${what}: Figma Desktop is not connected to Figma's servers (${tries}). ${cause} Pages that are already loaded can still be read.${limits}`;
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
  // Without this, every page of a document search would wait for the same missing connection.
  if (windowHidden && disconnectedAt !== null && now() - disconnectedAt < DISCONNECTED_MS) {
    throw new FigmaLoadTimeoutError(loadTimeoutMessage({ pageId: page.id, pageName: page.name }, 0, 0, true), 0, 0, FIGMA_OFFLINE);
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
      if (staysDisconnected(now()) && error.offline) disconnectedAt = now();
      throw new FigmaLoadTimeoutError(loadTimeoutMessage({ pageId: page.id, pageName: page.name }, error.attempts, error.elapsedMs, error.offline), error.attempts, error.elapsedMs, error.original);
    }
    throw error;
  }
  loadedPages.add(page.id);
  disconnectedAt = null;
  return { id: page.id, name: page.name, alreadyLoaded: false, attempts, elapsedMs: now() - start };
}

// ---------------------------------------------------------------------------
// Finding nodes without an await per node

export type Match = { query?: string; types?: Set<string> | null };

/**
 * Text form used to compare names: case-insensitive, and "İ", "I", "ı" and "i" are the same
 * letter. Plain toLowerCase() turns "İ" into "i" + U+0307 and "I" into "i", so "işletme" never
 * matched "İşletme" and "ışık" never matched "IŞIK".
 */
export function foldText(text: string) {
  return text.normalize("NFC").toLowerCase().replace(/i\u0307/g, "i").replace(/\u0131/g, "i");
}

function nameMatches(node: LooseNode, query: string | undefined) {
  return !query || foldText(String(node.name ?? "")).includes(query);
}

/**
 * Nodes under root (root included unless it is a page or the document) whose name
 * contains query (see foldText) and whose type is in types. Uses Figma's native
 * findAllWithCriteria / findAll where available: one call per root instead of one
 * await per node.
 */
export function findMatches(root: LooseNode, match: Match): LooseNode[] {
  const { types } = match;
  const query = match.query ? foldText(match.query) : undefined;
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
  reason?: "limit" | "timeBudget" | "pageLoad" | "pageNotFound";
  elapsedMs: number;
};

export type PageSearchOptions = {
  /** Stop starting new pages once this much time has passed; the result is partial. */
  timeBudgetMs?: number;
  command?: string;
  now?: () => number;
  load?: (page: LoadablePage) => Promise<unknown>;
};

/** done: the caller has enough results. more: it also left matches of this root out. */
export type VisitResult = boolean | { done: boolean; more: boolean };

export function visitOutcome(result: VisitResult) {
  return typeof result === "boolean" ? { done: result, more: false } : result;
}

/**
 * Loads and searches pages one by one. Once visit reports done, the remaining pages are
 * skipped; the report is truncated if pages or matches were left out. A page Figma cannot
 * load is skipped and listed, not fatal.
 */
export async function searchPages(
  pages: readonly LoadablePage[],
  visit: (page: LoadablePage) => Promise<VisitResult> | VisitResult,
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
