import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { DemoRepository } from "../src/repository.js";

const PROJECT = "proj_langsmith_support";

async function mintKey(app: ReturnType<typeof createApp>): Promise<string> {
  const res = await app.request("/api/api-keys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "removed-gate-caller" })
  });
  return (await res.json() as { key: string }).key;
}

function post(app: ReturnType<typeof createApp>, key: string, body: unknown) {
  return app.request("/api/v1/gate-checks", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body)
  });
}

describe("POST /api/v1/gate-checks — removed product-policy write", () => {
  it("still requires an API key", async () => {
    const app = createApp(new DemoRepository());
    const res = await app.request("/api/v1/gate-checks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    expect(res.status).toBe(401);
  });

  it("returns 410 before parsing valid or malformed legacy bodies and creates no state", async () => {
    const repository = new DemoRepository();
    const app = createApp(repository);
    const key = await mintKey(app);

    for (const body of [
      { candidates: [{ goldenCaseId: "case_101", output: { answer: "candidate" } }] },
      { malformed: true }
    ]) {
      const res = await post(app, key, body);
      expect(res.status).toBe(410);
      expect(res.headers.get("deprecation")).toBe("true");
      expect(res.headers.get("warning")).toContain("release_evidence");
      expect(await res.json()).toMatchObject({ code: "product_gate_writes_removed" });
    }

    expect(await repository.listEvalRuns(PROJECT)).toHaveLength(0);
  });
});

describe("gate-check history reads — removed", () => {
  it("no longer serves the session list, session detail, or API-keyed detail", async () => {
    const app = createApp(new DemoRepository());
    const key = await mintKey(app);

    expect((await app.request("/api/gate-checks")).status).toBe(404);
    expect((await app.request("/api/gate-checks/gate_any")).status).toBe(404);
    expect((await app.request("/api/v1/gate-checks/gate_any", {
      headers: { authorization: `Bearer ${key}` }
    })).status).toBe(404);
  });
});
