import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DashboardSummary } from "@rubrist/shared";

// A first import whose evaluator provider has no key never gets an
// assessment: the worker fails each item as permanently unavailable. The
// overview must say that, not "it may still be running".

const dom = new JSDOM("<!doctype html><body></body>");
for (const name of ["window", "document", "navigator", "HTMLElement", "Event", "Node"] as const) {
  vi.stubGlobal(name, (dom.window as unknown as Record<string, unknown>)[name]);
}
const { createRoot } = await import("react-dom/client");

const Element = ({ children }: { children?: unknown }) => createElement("div", null, children as never);
const api = vi.hoisted(() => ({ fetchJudgeProviders: vi.fn(), signOffSkillVersion: vi.fn() }));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/ui/button", () => ({ Button: Element }));
vi.mock("@/components/first-project-key", () => ({ FirstProjectKeyCard: () => null }));
vi.mock("@/components/first-verdict", () => ({ FirstVerdictCard: () => null }));
vi.mock("@/components/first-run-setup-ledger", () => ({ FirstRunSetupLedger: () => null }));
vi.mock("@/components/rubrist", () => ({
  SectionHead: ({ title, sub }: { title?: unknown; sub?: unknown }) => createElement("div", null, title as never, " ", sub as never),
  KPI: () => null,
  KPIRow: () => null,
  ProvBanner: ({ text, cta }: { text?: unknown; cta?: unknown }) => createElement("div", null, text as never, cta as never)
}));
vi.mock("@/lib/journey", async () => import("../src/lib/journey.js"));
vi.mock("@/lib/api", () => ({ ...api, ApiError: class extends Error {} }));

const { DashboardProvisional } = await import("../src/screens/dashboard-provisional.js");

function tracingDashboard(viewerRole: "owner" | "member" = "owner"): DashboardSummary {
  return {
    project: { id: "project_1", mode: "tracing", importedTraceCount: 3, autoJudgedTraceCount: 0, traceProvider: "langsmith" },
    skill: {
      id: "skill_1",
      isStarter: true,
      currentVersion: {
        id: "version_starter",
        version: "0.1.0",
        status: "draft",
        approvedAt: null,
        executionBinding: { provider: "anthropic" }
      }
    },
    currentVersionResultCount: 0,
    goldenSetSize: 0,
    exceptions: [],
    viewerRole
  } as unknown as DashboardSummary;
}

const availability = (available: boolean) => ({
  providers: [{ provider: "anthropic", label: "Anthropic", available, credentialSource: available ? "project" : null, modelSelection: "catalog" }]
});

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.fetchJudgeProviders.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function mount(dashboard: DashboardSummary) {
  await act(async () => root.render(createElement(DashboardProvisional, { dashboard, onSignedOff: vi.fn() })));
}

it("names the missing provider key and points an owner to Settings", async () => {
  api.fetchJudgeProviders.mockResolvedValue(availability(false));
  await mount(tracingDashboard());
  expect(api.fetchJudgeProviders).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("no Anthropic key is configured, so the evaluator cannot run");
  expect(container.textContent).toContain("Add the Anthropic key");
  expect(container.textContent).not.toContain("may still be running");
});

it("tells a member to ask an owner", async () => {
  api.fetchJudgeProviders.mockResolvedValue(availability(false));
  await mount(tracingDashboard("member"));
  expect(container.textContent).toContain("Ask a project owner to add one in Settings");
  expect(container.textContent).not.toContain("Add the Anthropic key");
});

it("keeps the neutral copy when the key exists or availability cannot be read", async () => {
  api.fetchJudgeProviders.mockResolvedValue(availability(true));
  await mount(tracingDashboard());
  expect(container.textContent).toContain("may still be running");

  api.fetchJudgeProviders.mockRejectedValue(new Error("offline"));
  await mount({ ...tracingDashboard(), skill: { ...tracingDashboard().skill, currentVersion: { ...tracingDashboard().skill.currentVersion, executionBinding: { provider: "openai" } } } } as unknown as DashboardSummary);
  expect(container.textContent).toContain("may still be running");
});
