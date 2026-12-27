import { expect, test } from "bun:test";

const source = await Bun.file(new URL("../public/overlay.js", import.meta.url)).text();

class FakeElement {
  textContent = "";
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  classes = new Set<string>();
  children = new Map<string, FakeElement>();
  classList = {
    add: (c: string) => void this.classes.add(c),
    remove: (c: string) => void this.classes.delete(c),
    toggle: (c: string, on: boolean) => void (on ? this.classes.add(c) : this.classes.delete(c)),
  };
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  querySelector(selector: string): FakeElement {
    if (!this.children.has(selector)) this.children.set(selector, new FakeElement());
    return this.children.get(selector)!;
  }
}

/** Runs overlay.js in a page with a virtual clock and a stubbed /api/stats. */
function openOverlay(initial: Record<string, unknown>) {
  const stats = {
    revenue: 0,
    revenueGoal: 1000,
    costTotal: 0,
    costBudgetCap: 100,
    displayMode: "both",
    rotationInterval: 10,
    theme: "cyberpunk",
    milestones: [],
    triggeredMilestones: [],
    ...initial,
  };
  const elements = new Map<string, FakeElement>();
  const byId = (id: string) => {
    if (!elements.has(id)) elements.set(id, new FakeElement());
    return elements.get(id)!;
  };

  let now = 0;
  let nextId = 1;
  // As in a browser, timers are plain numbers.
  const timers = new Map<number, { at: number; every: number; run: () => void }>();
  const schedule = (run: () => void, delay: number, every: number) => {
    timers.set(nextId, { at: now + delay, every, run });
    return nextId++;
  };

  new Function(
    "document", "performance", "fetch", "setTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "window",
    source
  )(
    { getElementById: byId },
    { now: () => now },
    async () => ({ ok: true, json: async () => ({ ...stats }) }),
    (run: () => void, delay: number) => schedule(run, delay, 0),
    (run: () => void, delay: number) => schedule(run, delay, delay),
    (id: number) => timers.delete(id),
    (run: (t: number) => void) => schedule(() => run(now), 16, 0),
    {}
  );

  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    stats,
    byId,
    settle,
    async advance(ms: number) {
      await settle();
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, timer] = due;
        now = timer.at;
        if (timer.every) timer.at += timer.every;
        else timers.delete(id);
        timer.run();
        // Only polls do async work; letting them finish keeps the order realistic.
        if (timer.every) await settle();
      }
      now = end;
    },
  };
}

test("shows the current amounts on the first update", async () => {
  const page = openOverlay({ revenue: 450, costTotal: 75 });
  await page.settle();
  expect(page.byId("revenue-bar").querySelector(".bar-current").textContent).toBe("$450");
  expect(page.byId("cost-bar").querySelector(".bar-current").textContent).toBe("$75");
  expect(page.byId("counter-display").querySelector(".revenue-text").textContent).toBe("REVENUE $450");
  expect(page.byId("counter-display").querySelector(".cost-text").textContent).toBe("COSTS $75");
});

test("counts up to a changed amount", async () => {
  const page = openOverlay({ revenue: 100 });
  await page.settle();
  page.stats.revenue = 200;
  await page.advance(4000);
  expect(page.byId("revenue-bar").querySelector(".bar-current").textContent).toBe("$200");
});

test("rotate mode alternates the bars at the configured interval", async () => {
  const page = openOverlay({ displayMode: "rotate", rotationInterval: 10 });
  const visible = () => [
    page.byId("revenue-bar").classes.has("visible"),
    page.byId("cost-bar").classes.has("visible"),
  ];
  await page.advance(9000);
  expect(visible()).toEqual([true, false]);
  await page.advance(2000);
  expect(visible()).toEqual([false, true]);
  await page.advance(10_000);
  expect(visible()).toEqual([true, false]);
});

test("a new rotation interval takes effect on the next poll", async () => {
  const page = openOverlay({ displayMode: "rotate", rotationInterval: 60 });
  await page.advance(5000);
  page.stats.rotationInterval = 3;
  await page.advance(6000);
  expect(page.byId("cost-bar").classes.has("visible")).toBe(true);
});
