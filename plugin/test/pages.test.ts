// Tests for plugin/src/pages.ts: Figma's page-load limit and page-by-page search.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  ensurePageLoaded,
  FigmaLoadTimeoutError,
  findMatches,
  getLastLoadFailure,
  isFigmaLoadTimeout,
  loadTimeoutMessage,
  recordLoadFailure,
  resetPageState,
  searchPages,
  withLoadRetry,
  type LoadablePage
} from "../src/pages";

const FIGMA_ERROR = "Unable to establish connection to Figma after 10 seconds. Please check your internet connection.";

/** A fake clock: sleep and each call advance it. */
function clock() {
  let time = 0;
  return {
    now: () => time,
    advance: (ms: number) => { time += ms; },
    sleep: async (ms: number) => { time += ms; }
  };
}

type FakeNode = { id: string; name: string; type: string; children?: FakeNode[] };

function tree(type: string, id: string, name: string, children: FakeNode[] = []): FakeNode {
  return { id, name, type, children };
}

/** A page that behaves like Figma's: findAll/findAllWithCriteria over its descendants. */
function page(id: string, name: string, children: FakeNode[], loadAsync?: () => Promise<void>): LoadablePage & { calls: { findAll: number } } {
  const descendants = () => {
    const out: FakeNode[] = [];
    const visit = (node: FakeNode) => { out.push(node); node.children?.forEach(visit); };
    children.forEach(visit);
    return out;
  };
  const calls = { findAll: 0 };
  return {
    id,
    name,
    type: "PAGE",
    children,
    calls,
    loadAsync,
    findAll(callback?: (node: any) => boolean) {
      calls.findAll += 1;
      return descendants().filter((node) => (callback ? callback(node) : true));
    },
    findAllWithCriteria(criteria: { types: string[] }) {
      calls.findAll += 1;
      return descendants().filter((node) => criteria.types.includes(node.type));
    }
  };
}

beforeEach(() => resetPageState());

describe("isFigmaLoadTimeout", () => {
  it("recognises Figma's page-load error and nothing else", () => {
    assert.equal(isFigmaLoadTimeout(new Error(FIGMA_ERROR)), true);
    assert.equal(isFigmaLoadTimeout(FIGMA_ERROR), true);
    assert.equal(isFigmaLoadTimeout(new Error("Node not found: 1:2")), false);
  });
});

describe("withLoadRetry", () => {
  it("retries Figma's load error until the call succeeds", async () => {
    const time = clock();
    let calls = 0;
    const result = await withLoadRetry(async () => {
      calls += 1;
      time.advance(10000);
      if (calls < 3) throw new Error(FIGMA_ERROR);
      return "node";
    }, { now: time.now, sleep: time.sleep });
    assert.equal(result, "node");
    assert.equal(calls, 3);
  });

  it("throws other errors at once", async () => {
    let calls = 0;
    await assert.rejects(withLoadRetry(async () => { calls += 1; throw new Error("boom"); }), /boom/);
    assert.equal(calls, 1);
  });

  it("stops at the time budget and reports attempts and elapsed time", async () => {
    const time = clock();
    let calls = 0;
    await assert.rejects(
      withLoadRetry(async () => { calls += 1; time.advance(10000); throw new Error(FIGMA_ERROR); }, { now: time.now, sleep: time.sleep, budgetMs: 25000, attempts: 10 }),
      (error: unknown) => {
        assert.ok(error instanceof FigmaLoadTimeoutError);
        assert.equal(error.attempts, 2);
        assert.ok(error.elapsedMs <= 25000, "never past the budget");
        return true;
      }
    );
    assert.equal(calls, 2);
  });
});

describe("withLoadRetry, hanging load", () => {
  it("keeps to the budget although timers stand still while Figma loads", async () => {
    const time = clock();
    let calls = 0;
    await assert.rejects(
      withLoadRetry(async () => { calls += 1; time.advance(22000); throw new Error(FIGMA_ERROR); }, { now: time.now, sleep: time.sleep }),
      FigmaLoadTimeoutError
    );
    assert.deepEqual([calls, time.now() <= 55000], [2, true]);
  });

  it("gives up when the budget ends, even in the middle of an attempt", async () => {
    const startedAt = Date.now();
    await assert.rejects(withLoadRetry(() => new Promise(() => {}), { budgetMs: 100 }), FigmaLoadTimeoutError);
    assert.ok(Date.now() - startedAt < 1000);
  });
});

describe("loadTimeoutMessage", () => {
  it("names the page, the possible causes and what to do", () => {
    const text = loadTimeoutMessage({ pageId: "2:4", pageName: "Products ✅" }, 5, 51000);
    assert.match(text, /Products ✅/);
    assert.match(text, /2:4/);
    assert.match(text, /5 attempts \(51 s\)/);
    assert.match(text, /very large.*lost its connection/);
    assert.doesNotMatch(text, /node id/);
    assert.doesNotMatch(text, /internet/i);
  });

  it("names the node when the page is unknown", () => {
    const text = loadTimeoutMessage({ nodeId: "1282:10358" }, 2, 20000);
    assert.match(text, /node 1282:10358/);
    assert.match(text, /figma_load_page/);
    assert.match(text, /\(1\) the node id does not exist/);
  });

  it("puts the connection first once different pages fail in a row", () => {
    recordLoadFailure({ pageId: "2:4", attempts: 1, elapsedMs: 1, error: "" });
    assert.match(loadTimeoutMessage({ pageId: "2:4" }, 1, 1), /\(1\) the page is very large/);
    recordLoadFailure({ pageId: "2:6", attempts: 1, elapsedMs: 1, error: "" });
    assert.match(loadTimeoutMessage({ pageId: "2:6" }, 1, 1), /\(1\) Figma Desktop has lost its connection.*2 different pages/);
  });
});

describe("ensurePageLoaded", () => {
  it("loads a page once per session", async () => {
    let loads = 0;
    const products = page("2:4", "Products", [], async () => { loads += 1; });
    const first = await ensurePageLoaded(products);
    const second = await ensurePageLoaded(products);
    assert.equal(loads, 1);
    assert.equal(first.alreadyLoaded, false);
    assert.equal(second.alreadyLoaded, true);
  });

  it("retries a slow page and records the failure when it never loads", async () => {
    const time = clock();
    const products = page("2:4", "Products", [], async () => { time.advance(10000); throw new Error(FIGMA_ERROR); });
    await assert.rejects(
      ensurePageLoaded(products, { now: time.now, sleep: time.sleep, attempts: 2, command: "load_page" }),
      /Page load timed out .*"Products" \(2:4\).*2 attempts/
    );
    const failure = getLastLoadFailure();
    assert.equal(failure?.pageId, "2:4");
    assert.equal(failure?.attempts, 2);
    assert.equal(failure?.command, "load_page");
  });
});

describe("findMatches", () => {
  const products = page("2:4", "Products", [
    tree("SECTION", "1:1", "Business list", [tree("FRAME", "1:2", "Business card"), tree("TEXT", "1:3", "business label")]),
    tree("FRAME", "1:4", "Other")
  ]);

  it("matches name (case-insensitive) and type, in document order", () => {
    const found = findMatches(products, { query: "business", types: new Set(["FRAME", "SECTION"]) });
    assert.deepEqual(found.map((node) => node.id), ["1:1", "1:2"]);
  });

  it("includes a non-page root that matches", () => {
    const section = products.children![0] as any;
    const found = findMatches(section, { query: "business", types: null });
    assert.deepEqual(found.map((node) => node.id), ["1:1", "1:2", "1:3"]);
  });

  it("falls back to findAll when findAllWithCriteria rejects the types", () => {
    const strict = { ...products, findAllWithCriteria() { throw new Error("invalid type"); } };
    const found = findMatches(strict, { types: new Set(["FRAME", "NOT_A_TYPE"]) });
    assert.deepEqual(found.map((node) => node.id), ["1:2", "1:4"]);
  });
});

describe("searchPages", () => {
  const pages = () => [
    page("0:1", "Cover", [tree("FRAME", "a", "Business cover")]),
    page("2:4", "Products", [tree("FRAME", "b", "Business card"), tree("FRAME", "c", "Business row")]),
    page("2:6", "Settings", [tree("FRAME", "d", "Business settings")])
  ];

  it("searches every page when nothing stops it", async () => {
    const all = pages();
    const found: string[] = [];
    const report = await searchPages(all, (p) => { found.push(...findMatches(p, { query: "zzqq" }).map((n) => n.id)); return false; }, { load: async () => {} });
    assert.equal(found.length, 0);
    assert.equal(report.truncated, false);
    assert.equal(report.searchedPages.length, 3);
    assert.equal(report.skippedPages.length, 0);
  });

  it("stops at the limit and does not touch the remaining pages", async () => {
    const all = pages();
    const found: string[] = [];
    const limit = 2;
    const report = await searchPages(all, (p) => {
      for (const node of findMatches(p, { query: "business" })) {
        if (found.length >= limit) break;
        found.push(node.id);
      }
      return found.length >= limit;
    }, { load: async () => {} });
    assert.deepEqual(found, ["a", "b"]);
    assert.equal(report.truncated, true);
    assert.equal(report.reason, "limit");
    assert.deepEqual(report.skippedPages.map((p) => p.id), ["2:6"]);
    assert.equal(all[2].calls.findAll, 0);
  });

  it("is truncated when the last page has more matches than the limit", async () => {
    const last = pages().slice(2);
    const cut = await searchPages(last, () => ({ done: true, more: true }), { load: async () => {} });
    assert.deepEqual([cut.truncated, cut.reason], [true, "limit"]);
    const exact = await searchPages(last, () => ({ done: true, more: false }), { load: async () => {} });
    assert.equal(exact.truncated, false);
  });

  it("returns a partial result once the time budget is spent", async () => {
    const time = clock();
    const all = pages();
    const report = await searchPages(all, () => { time.advance(30000); return false; }, { load: async () => {}, now: time.now, timeBudgetMs: 45000 });
    assert.equal(report.truncated, true);
    assert.equal(report.reason, "timeBudget");
    assert.deepEqual(report.searchedPages.map((p) => p.id), ["0:1", "2:4"]);
    assert.deepEqual(report.skippedPages.map((p) => p.id), ["2:6"]);
  });

  it("skips a page Figma cannot load and goes on", async () => {
    const all = pages();
    const report = await searchPages(all, () => false, {
      load: async (p) => { if (p.id === "2:4") throw new Error("Page load timed out"); }
    });
    assert.deepEqual(report.searchedPages.map((p) => p.id), ["0:1", "2:6"]);
    assert.equal(report.skippedPages[0].id, "2:4");
    assert.equal(report.truncated, true);
    assert.equal(report.reason, "pageLoad");
  });
});
