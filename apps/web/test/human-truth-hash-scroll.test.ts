import { act, createElement, type ReactNode } from "react";
import { JSDOM } from "jsdom";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The sidebar's Calibration entry and the "Manage current batch" step link to
// /human-truth#review-batches. React Router doesn't scroll to a hash, so Human
// truth does, once its batches have loaded.

const harness = vi.hoisted(() => ({
  batches: vi.fn(),
  instructions: vi.fn()
}));

const Element = ({ children, ...props }: { children?: ReactNode }) => createElement("div", props, children);

vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => createElement("button", { onClick }, children)
}));
vi.mock("@/components/ui/card", () => ({ Card: Element, CardContent: Element, CardHeader: Element, CardTitle: Element }));
vi.mock("@/components/rubrist", () => ({
  SectionHead: ({ title, right }: { title: string; right?: ReactNode }) => createElement("header", null, title, right)
}));
vi.mock("@/components/binary-calibration-panel", () => ({ BinaryCalibrationPanel: Element }));
vi.mock("@/components/evaluator-lifecycle-panel", () => ({ EvaluatorLifecyclePanel: Element }));
vi.mock("@/components/database-mode-required", () => ({ DatabaseModeRequired: Element }));
vi.mock("@/lib/app-mode", () => ({ useAppMode: () => ({ authEnabled: true, demoMode: false }) }));
vi.mock("@/lib/criterion-context", () => ({ useCriterion: () => ({ selectedChoice: null, href: (path: string) => path }) }));
vi.mock("@/lib/dashboard-context", () => ({ useDashboard: () => ({ dashboard: null }) }));
vi.mock("@/lib/governed-review-api", () => ({
  fetchGovernedBatches: harness.batches,
  fetchGovernedInstructions: harness.instructions,
  transitionGovernedBatch: vi.fn()
}));

const dom = new JSDOM("<!doctype html><body></body>", { url: "http://localhost/" });
for (const name of ["window", "document", "navigator", "HTMLElement", "Event", "MouseEvent", "Node"] as const) {
  vi.stubGlobal(name, dom.window[name]);
}
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
const scrolledTo: string[] = [];
dom.window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolledTo.push(this.id); };

const { createRoot } = await import("react-dom/client");
const { createMemoryRouter, Link, RouterProvider } = await import("react-router-dom");
const { HumanTruthScreen } = await import("../src/screens/human-truth.js");

const CALIBRATION = "/human-truth?criterionId=criterion_one#review-batches";
const toCalibration = createElement(Link, { to: CALIBRATION, id: "calibration-link" }, "Calibration");

let root: ReturnType<typeof createRoot>;
let resolveBatches: (() => void) | null = null;

function render(path: string) {
  const router = createMemoryRouter([
    { path: "/", element: toCalibration },
    { path: "/human-truth", element: createElement("div", null, toCalibration, createElement(HumanTruthScreen)) }
  ], { initialEntries: [path] });
  return act(async () => root.render(createElement(RouterProvider, { router })));
}

async function click(id: string) {
  await act(async () => {
    document.getElementById(id)!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  });
}

async function finishLoading() {
  await act(async () => { resolveBatches?.(); });
}

describe("Human truth hash scroll", () => {
  beforeEach(() => {
    scrolledTo.length = 0;
    harness.batches.mockImplementation(() => new Promise((resolve) => { resolveBatches = () => resolve([]); }));
    harness.instructions.mockResolvedValue([]);
    document.body.innerHTML = "<div id='root'></div>";
    root = createRoot(document.getElementById("root")!);
  });
  afterEach(async () => { await act(async () => root.unmount()); });
  afterAll(() => { dom.window.close(); vi.unstubAllGlobals(); });

  it("scrolls to the review batches after they load when arriving from another page", async () => {
    await render("/");
    await click("calibration-link");
    expect(scrolledTo).toEqual([]);
    await finishLoading();
    expect(scrolledTo).toEqual(["review-batches"]);
  });

  it("scrolls again when the link is followed on Human truth itself, but not on a data refresh", async () => {
    await render("/human-truth?criterionId=criterion_one");
    await finishLoading();
    expect(scrolledTo).toEqual([]);

    await click("calibration-link");
    expect(scrolledTo).toEqual(["review-batches"]);

    await act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("Refresh"))!.click(); });
    await finishLoading();
    expect(scrolledTo).toEqual(["review-batches"]);

    await click("calibration-link");
    expect(scrolledTo).toEqual(["review-batches", "review-batches"]);
  });
});
