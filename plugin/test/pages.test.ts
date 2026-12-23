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
  markPageLoaded,
  resetPageState,
  searchPages,
  setWindowHidden,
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
  beforeEach(resetPageState);

  it("blames the hidden window when Figma has no connection, and says how to fix it", () => {
    setWindowHidden(true);
    const text = loadTimeoutMessage({ pageId: "2:4", pageName: "Products ✅" }, 1, 11000, true);
    assert.match(text, /page "Products ✅" \(2:4\).*not connected to Figma's servers \(1 attempt, 11 s\)/);
    assert.match(text, /covered by other windows, minimized.*to the front.*retry/);
    assert.doesNotMatch(text, /very large|node id/);
  });

  it("does not blame the window when it is visible", () => {
    const text = loadTimeoutMessage({ nodeId: "1282:10358" }, 4, 50000, true);
    assert.match(text, /node 1282:10358.*not connected.*4 attempts, 50 s.*internet connection is down/);
    assert.match(text, /node id may also not exist/);
    assert.doesNotMatch(text, /very large|covered/);
  });

  it("calls a page large only when Figma was connected and just too slow", () => {
    const text = loadTimeoutMessage({ pageId: "2:4", pageName: "Big" }, 1, 55000, false);
    assert.match(text, /did not finish loading page "Big".*may be very large/);
    assert.doesNotMatch(text, /not connected|hidden/);
    setWindowHidden(true);
    assert.match(loadTimeoutMessage({ pageId: "2:4" }, 1, 55000, false), /window is hidden/);
  });
});

describe("a hidden Figma window", () => {
  beforeEach(resetPageState);
  const offline = async () => { throw new Error(FIGMA_ERROR); };

  it("gets one attempt, because Figma does not reconnect there", async () => {
    let calls = 0;
    const load = async () => { calls += 1; throw new Error(FIGMA_ERROR); };
    setWindowHidden(true);
    await assert.rejects(withLoadRetry(load, { delayMs: 0 }), (error: any) => error.attempts === 1 && error.offline);
    setWindowHidden(false);
    await assert.rejects(withLoadRetry(load, { delayMs: 0, attempts: 3 }), FigmaLoadTimeoutError);
    assert.equal(calls, 4);
  });

  it("retries when the window becomes visible during the attempt", async () => {
    setWindowHidden(true);
    let calls = 0;
    const result = await withLoadRetry(async () => {
      calls += 1;
      if (calls === 1) { setWindowHidden(false); throw new Error(FIGMA_ERROR); }
      return "loaded";
    }, { delayMs: 0 });
    assert.equal(result, "loaded");
  });

  it("retries after a short moment of visibility, but not long after it", async () => {
    const attempts = async (hiddenForMs: number) => {
      resetPageState();
      const time = clock();
      setWindowHidden(false, 0);
      setWindowHidden(true, 0);
      time.advance(hiddenForMs);
      let calls = 0;
      await withLoadRetry(async () => {
        calls += 1;
        time.advance(10000);
        if (calls === 1) throw new Error(FIGMA_ERROR);
      }, { now: time.now, sleep: time.sleep }).catch(() => {});
      return calls;
    };
    assert.equal(await attempts(1000), 2);
    assert.equal(await attempts(20000), 1);
  });

  it("does not make every page of a search wait for the missing connection", async () => {
    setWindowHidden(true);
    let loads = 0;
    const away = (id: string) => page(id, id, [], async () => { loads += 1; return offline(); });
    const open = page("0:3", "Open", [tree("TEXT", "3:1", "a")], async () => { throw new Error("already loaded"); });
    markPageLoaded("0:3");
    const report = await searchPages([away("0:1"), away("0:2"), open, away("0:4")], () => false);
    assert.equal(loads, 1);
    assert.deepEqual([report.searchedPages.map((item) => item.id), report.skippedPages.map((item) => item.id), report.truncated, report.reason], [["0:3"], ["0:1", "0:2", "0:4"], true, "pageLoad"]);
    assert.match(report.skippedPages[1].reason, /covered by other windows/);
  });

  it("tries again after a while, and at once when the window is visible", async () => {
    setWindowHidden(true);
    let time = 0;
    let loads = 0;
    const target = page("0:1", "One", [], async () => { loads += 1; return offline(); });
    const load = () => assert.rejects(ensurePageLoaded(target, { now: () => time }), FigmaLoadTimeoutError);
    await load();
    await load();
    assert.equal(loads, 1);
    time += 15000;
    await load();
    assert.equal(loads, 2);
    setWindowHidden(false);
    target.loadAsync = async () => { loads += 1; };
    await ensurePageLoaded(target, { now: () => time });
    assert.equal(loads, 3);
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
      /Cannot read page "Products" \(2:4\).*2 attempts/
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
