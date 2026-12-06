import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

vi.mock("@/lib/utils", () => ({
  cn: (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" ")
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light", setTheme: vi.fn() })
}));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { name: "Owner", email: "owner@example.com" } } })
}));
vi.mock("@/lib/app-mode", () => ({
  useAppMode: () => ({ demoMode: false })
}));
vi.mock("@/lib/criterion-context", () => ({
  useCriterion: () => ({ href: (path: string) => `${path}?criterionId=criterion_one` })
}));
vi.mock("@/lib/api", () => ({
  fetchProjects: vi.fn(),
  selectProject: vi.fn(),
  selectedProjectId: () => null
}));
vi.mock("@/components/project-create", () => ({
  NewProjectModal: () => null
}));
vi.mock("@/components/rubrist-brand", () => ({
  RubristBrand: () => createElement("span", null, "rubrist")
}));

const { Sidebar } = await import("../src/components/layout/sidebar.js");

function renderSidebar(bench: boolean, path = "/"): string {
  return renderToStaticMarkup(createElement(
    MemoryRouter,
    { initialEntries: [path] },
    createElement(Sidebar, { bench, exceptionsCount: 3 })
  ));
}

describe("single workspace navigation", () => {
  it.each([false, true])("ignores every historical preference (bench=%s)", (bench) => {
    const dom = new JSDOM("", { url: "https://rubrist.example" });
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    try {
      const baseline = renderSidebar(bench);
      for (const mode of ["pm", "dev", "exec", "unknown"]) {
        dom.window.localStorage.setItem("rubrist.mode", mode);
        dom.window.document.documentElement.className = mode === "dev" ? "dev" : "";
        expect(renderSidebar(bench)).toBe(baseline);
      }
      const doc = new JSDOM(baseline).window.document;
      const links = [...doc.querySelectorAll('nav a')].map((link) => link.getAttribute("href"));
      for (const path of ["/", "/datasets", "/exceptions", "/review-queues", "/criteria", "/skill", "/golden", "/analyze", "/human-truth", "/reliability", "/production-calibration", "/integrations", "/settings"]) {
        expect(links).toContain(`${path}?criterionId=criterion_one`);
      }
      expect(links.includes("/traces?criterionId=criterion_one")).toBe(!bench);
      expect(new Set(links).size).toBe(links.length);
      expect(doc.body.textContent).not.toMatch(/Workspace display|Guided|Technical|Summary|1 · Define/);
      expect(doc.body.textContent).toContain("Human truth · governed");
      expect(doc.body.textContent).toContain("Saved review queues · ungoverned");
      expect(doc.body.textContent).toContain("Ungoverned review & diagnostics");
    } finally {
      vi.unstubAllGlobals();
      dom.window.close();
    }
  });

  it.each([false, true])("leads with the governed lifecycle and groups ungoverned entries after it (bench=%s)", (bench) => {
    const doc = new JSDOM(renderSidebar(bench)).window.document;
    const groups = [...doc.querySelectorAll("nav > div")].map((group) => ({
      label: group.querySelector("span")?.textContent,
      items: [...group.querySelectorAll("a")].map((link) => link.textContent)
    }));
    expect(groups.map((group) => group.label)).toEqual([
      "Start", "Governed lifecycle", "Evaluator work", "Evidence", "Ungoverned review & diagnostics", "Setup"
    ]);
    expect(groups[1]!.items).toEqual(["Analyze · find failures", "Human truth · governed", "Calibration · sealed batches"]);
    expect(groups[4]!.items).toEqual([
      "Review queue · ungoverned3", "Saved review queues · ungoverned", "Reliability signals", "Production calibration"
    ]);
    const ungoverned = groups.flatMap((group, index) => group.items.filter((item) => /ungoverned/i.test(item ?? "")).map(() => index));
    expect(new Set(ungoverned)).toEqual(new Set([4]));
  });

  it.each([false, true])("gives every linked route exactly one entry plus the calibration section (bench=%s)", (bench) => {
    const doc = new JSDOM(renderSidebar(bench)).window.document;
    const hrefs = [...doc.querySelectorAll("nav a")].map((link) => link.getAttribute("href")!);
    const routes = hrefs.filter((href) => !href.includes("#")).map((href) => href.split("?")[0]);
    expect(routes).toEqual([
      "/", "/analyze", "/human-truth", "/criteria", "/skill", "/golden",
      ...(bench ? [] : ["/traces"]), "/datasets",
      "/exceptions", "/review-queues", "/reliability", "/production-calibration", "/integrations", "/settings"
    ]);
    expect(hrefs.filter((href) => href.includes("#"))).toEqual(["/human-truth?criterionId=criterion_one#review-batches"]);
  });

  it.each([
    ["/human-truth?criterionId=criterion_one", "Human truth · governed"],
    ["/human-truth?criterionId=criterion_one#review-batches", "Calibration · sealed batches"],
    ["/human-truth/new/batch?criterionId=criterion_one", "Human truth · governed"]
  ])("highlights one Human truth entry at %s", (path, label) => {
    const doc = new JSDOM(renderSidebar(false, path)).window.document;
    const active = doc.querySelectorAll('a[aria-current="page"]');
    expect(active).toHaveLength(1);
    expect(active[0]?.textContent).toBe(label);
  });

  it.each([false, true])("highlights saved session details directly (bench=%s)", (bench) => {
    const doc = new JSDOM(renderSidebar(bench, "/review-queues/queue_one?criterionId=criterion_one")).window.document;
    const active = doc.querySelectorAll('a[aria-current="page"]');
    expect(active).toHaveLength(1);
    expect(active[0]?.getAttribute("href")).toBe("/review-queues?criterionId=criterion_one");
  });
});
