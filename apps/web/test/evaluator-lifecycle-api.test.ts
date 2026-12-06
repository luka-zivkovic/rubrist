import { afterEach,describe,expect,it,vi } from "vitest";
import { fetchAllEvaluatorLifecycles, fetchEvaluatorEvidencePack, fetchEvaluatorLifecycles } from "../src/lib/evaluator-lifecycle-api.js";

function json(value:unknown,status=200):Response {
  return new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json"}});
}

describe("evaluator lifecycle web API",()=>{
  afterEach(()=>vi.unstubAllGlobals());

  it("preserves the exact project role and no-store session boundary",async()=>{
    const fetchMock=vi.fn(async()=>json({
      page:{items:[],nextCursor:null,totalCount:"0"},
      projectRole:"owner"
    }));
    vi.stubGlobal("localStorage",{getItem:vi.fn(()=>"project_1")});
    vi.stubGlobal("fetch",fetchMock);
    await expect(fetchEvaluatorLifecycles()).resolves.toEqual({
      page:{items:[],nextCursor:null,totalCount:"0"},projectRole:"owner"
    });
    const init=fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).get("x-rubrist-project")).toBe("project_1");
  });

  it("fails closed when the server omits actor authority",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>json({
      page:{items:[],nextCursor:null,totalCount:"0"}
    })));
    await expect(fetchEvaluatorLifecycles()).rejects.toThrow("exact project role");
  });

  it("follows the bounded opaque cursor until the lifecycle history is complete",async()=>{
    const fetchMock=vi.fn()
      .mockResolvedValueOnce(json({page:{items:[],nextCursor:"cursor-2",totalCount:"0"},projectRole:"member"}))
      .mockResolvedValueOnce(json({page:{items:[],nextCursor:null,totalCount:"0"},projectRole:"member"}));
    vi.stubGlobal("fetch",fetchMock);
    await expect(fetchAllEvaluatorLifecycles()).resolves.toEqual({
      items:[],totalCount:"0",projectRole:"member"
    });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("cursor=cursor-2");
  });

  it("returns the evidence pack's exact bytes with the server's file name and digest",async()=>{
    const bytes=new TextEncoder().encode('{"contract":"rubrist/evaluator-evidence-pack/v1","packDigest":"sha256:ab"}');
    const fetchMock=vi.fn(async()=>new Response(bytes,{status:200,headers:{
      "content-type":"application/json; charset=utf-8",
      "content-disposition":'attachment; filename="rubrist-evidence-pack-skillv_1.json"',
      "x-rubrist-pack-digest":"sha256:ab"
    }}));
    vi.stubGlobal("localStorage",{getItem:vi.fn(()=>"project_1")});
    vi.stubGlobal("fetch",fetchMock);
    const pack=await fetchEvaluatorEvidencePack("skillv_1");
    expect(Array.from(pack.bytes)).toEqual(Array.from(bytes));
    expect(pack.fileName).toBe("rubrist-evidence-pack-skillv_1.json");
    expect(pack.packDigest).toBe("sha256:ab");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/evaluator-evidence-packs/skillv_1");
    expect(new Headers((fetchMock.mock.calls[0]?.[1] as RequestInit).headers).get("x-rubrist-project")).toBe("project_1");
  });

  it("surfaces the server's refusal when the evaluator is not active",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>json({error:"This evaluator version is candidate.",code:"evidence_pack_not_activated"},409)));
    await expect(fetchEvaluatorEvidencePack("skillv_1")).rejects.toMatchObject({status:409,code:"evidence_pack_not_activated"});
  });
});
