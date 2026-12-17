// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { findNameMatches, normalizeName } from "@/lib/utils/name-match";
import {
  evaluateRow,
  evaluateRows,
  toImportPayload,
  toReviewRows,
  type MemberRef,
  type ReviewRow,
} from "@/lib/utils/import-review";
import type { ExtractedRow } from "@/lib/schemas/import";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/require-auth", () => ({
  requireAuth: vi.fn().mockResolvedValue({ user: { email: "test@test.com" } }),
}));

const members: MemberRef[] = [
  { id: 1, full_name: "José García López", fee_amount: 30, paid_at: "2026-11-02", expires_at: "2026-12-02" },
  { id: 2, full_name: "Ana Martín", fee_amount: 35, paid_at: "2026-10-01", expires_at: "2026-11-01" },
  { id: 3, full_name: "Ana Martínez Ruiz", fee_amount: 30, paid_at: "2026-11-10", expires_at: "2026-12-10" },
];

const extracted = (over: Partial<ExtractedRow>): ExtractedRow => ({
  full_name: "",
  fee_amount: 30,
  paid_at: "2026-12-05",
  raw_text: "",
  notes: null,
  uncertain: false,
  ...over,
});

describe("normalizeName", () => {
  it("ignores case, accents and punctuation", () => {
    expect(normalizeName("  José  GARCÍA-lópez. ")).toBe("jose garcia lopez");
  });
});

describe("findNameMatches", () => {
  it("returns exact matches first", () => {
    const res = findNameMatches("ana martin", members);
    expect(res[0]).toMatchObject({ kind: "exact", member: { id: 2 } });
  });

  it("matches abbreviated names", () => {
    expect(findNameMatches("Jose G.", members)).toEqual([
      { kind: "partial", member: members[0] },
    ]);
  });

  it("does not match on a first name alone", () => {
    expect(findNameMatches("Ana", members)).toEqual([]);
  });
});

const TODAY = "2026-12-05";
const evalOne = (over: Partial<ExtractedRow>, list: MemberRef[] = members, patch: Partial<ReviewRow> = {}) => {
  const [row] = toReviewRows([extracted(over)]);
  return evaluateRow({ ...row, ...patch }, list, TODAY);
};

describe("evaluateRow", () => {
  it("renews a member whose name matches exactly", () => {
    expect(evalOne({ full_name: "ana martin", fee_amount: 35 })).toMatchObject({
      outcome: "renew",
      member: { id: 2 },
      expires_at: "2027-01-05",
      warnings: [],
    });
  });

  it("keeps prepaid days when renewing before expiry", () => {
    // Expires 10/12, pays 5/12 (25 days after the last payment): renewal from 10/12.
    expect(evalOne({ full_name: "Ana Martínez Ruiz" })).toMatchObject({ outcome: "renew", expires_at: "2027-01-10" });
  });

  it("creates a member whose name does not match exactly, warning about similar ones", () => {
    const e = evalOne({ full_name: "Jose Garcia" });
    expect(e).toMatchObject({ outcome: "create", member: null, expires_at: "2027-01-05" });
    expect(e.warnings).toEqual(["Parecido a: José García López"]);
  });

  it("turns into a renewal once the reviewer fixes the name", () => {
    expect(evalOne({ full_name: "Jose Garcia" }, members, { full_name: "José García López", paid_at: "2026-12-01" }))
      .toMatchObject({ outcome: "renew", member: { id: 1 } });
  });

  it("treats a payment days after the last one as a correction (3/12 → 5/12 expires 5/1)", () => {
    const manual = [{ id: 5, full_name: "Luis Pérez", fee_amount: 30, paid_at: "2026-12-03", expires_at: "2027-01-03" }];
    const e = evalOne({ full_name: "Luis Pérez" }, manual);
    expect(e).toMatchObject({ outcome: "correct", canBeNewPayment: true, expires_at: "2027-01-05" });
    expect(e.warnings).toEqual(["Corrige el pago del 03/12/2026"]);
  });

  it("a correction keeps prepaid days already carried by the expiry", () => {
    const manual = [{ id: 5, full_name: "Luis Pérez", fee_amount: 30, paid_at: "2026-12-03", expires_at: "2027-01-10" }];
    expect(evalOne({ full_name: "Luis Pérez" }, manual)).toMatchObject({ outcome: "correct", expires_at: "2027-01-10" });
  });

  it("lets the reviewer mark it as a second payment", () => {
    const manual = [{ id: 5, full_name: "Luis Pérez", fee_amount: 30, paid_at: "2026-12-03", expires_at: "2027-01-03" }];
    expect(evalOne({ full_name: "Luis Pérez" }, manual, { newPayment: true })).toMatchObject({
      outcome: "renew",
      expires_at: "2027-02-03",
      warnings: ["Segundo pago desde el 03/12/2026"],
    });
  });

  it("detects a payment already recorded", () => {
    expect(evalOne({ full_name: "José García López", paid_at: "2026-11-02" })).toMatchObject({ outcome: "applied" });
  });

  it("never imports 10 € pass lines", () => {
    expect(evalOne({ full_name: "Pedro", fee_amount: 10, paid_at: null })).toMatchObject({ outcome: "pass" });
  });

  it("reports what is missing", () => {
    expect(evalOne({ full_name: " ", fee_amount: null, paid_at: null }).errors).toEqual([
      "Falta el nombre",
      "Falta la fecha",
      "Falta el importe",
    ]);
  });

  it("asks the reviewer to pick among homonyms", () => {
    const twins = [...members, { ...members[1], id: 9 }];
    expect(evalOne({ full_name: "Ana Martín" }, twins)).toMatchObject({ outcome: "error", homonyms: [{ id: 2 }, { id: 9 }] });
    expect(evalOne({ full_name: "Ana Martín" }, twins, { member_id: 9 })).toMatchObject({ outcome: "renew", member: { id: 9 } });
  });

  it("warns about fee changes, doubtful reads and odd dates", () => {
    expect(evalOne({ full_name: "Ana Martín", fee_amount: 30 }).warnings).toEqual(["Cuota cambia 35 → 30 €"]);
    expect(evalOne({ full_name: "Nuevo", uncertain: true }).warnings).toEqual(["Lectura dudosa: compara con la foto"]);
    expect(evalOne({ full_name: "Nuevo", paid_at: "2026-12-20" }).warnings).toEqual(["Fecha futura"]);
    expect(evalOne({ full_name: "Nuevo", paid_at: "2026-09-01" }).warnings).toEqual(["Fecha antigua"]);
  });
});

describe("evaluateRows / toImportPayload", () => {
  it("flags a member renewed by two lines", () => {
    const rows = toReviewRows([extracted({ full_name: "Ana Martín" }), extracted({ full_name: "ana martin" })]);
    const evals = evaluateRows(rows, members, TODAY);
    expect(evals.map((e) => e.outcome)).toEqual(["error", "error"]);
    rows[1].include = false;
    expect(evaluateRows(rows, members, TODAY)[0].outcome).toBe("renew");
  });

  it("sends only included rows that do something", () => {
    const manual = [
      ...members,
      { id: 5, full_name: "Luis Pérez", fee_amount: 30, paid_at: "2026-12-03", expires_at: "2027-01-03" },
    ];
    const rows = toReviewRows([
      extracted({ full_name: "Ana Martín", fee_amount: 35 }),
      extracted({ full_name: "Pedro Sánchez" }),
      extracted({ full_name: "Luis Pérez" }),
      extracted({ full_name: "Bono", fee_amount: 10 }),
      extracted({ full_name: "Excluida" }),
    ]);
    rows[4].include = false;
    expect(toImportPayload(rows, evaluateRows(rows, manual, TODAY))).toEqual([
      { action: "renew", member_id: 2, correction: false, fee_amount: 35, paid_at: "2026-12-05", expires_at: "2027-01-05" },
      { action: "create", full_name: "Pedro Sánchez", notes: "", fee_amount: 30, paid_at: "2026-12-05", expires_at: "2027-01-05" },
      { action: "renew", member_id: 5, correction: true, fee_amount: 30, paid_at: "2026-12-05", expires_at: "2027-01-05" },
    ]);
  });
});

describe("POST /api/members/import/extract", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    vi.stubEnv("ANTHROPIC_MODEL", "");
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function post(file?: File) {
    const { POST } = await import("@/app/api/members/import/extract/route");
    const form = new FormData();
    if (file) form.append("image", file);
    return POST(new Request("http://localhost/api", { method: "POST", body: form }));
  }

  const json = { "content-type": "application/json" };
  const claudeReply = (text: string, stop_reason = "end_turn") =>
    new Response(
      JSON.stringify({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "thinking", thinking: "", signature: "x" }, ...(text ? [{ type: "text", text }] : [])],
        stop_reason,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200, headers: json }
    );
  const apiError = (status: number) =>
    new Response(JSON.stringify({ type: "error", error: { type: "error", message: "x" } }), {
      status,
      headers: { ...json, "retry-after-ms": "0" },
    });

  const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff])], "a.jpg", { type: "image/jpeg" });

  it("returns 503 when no API key is configured", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const res = await post(jpeg());
    expect(res.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-image uploads", async () => {
    const res = await post(new File(["x"], "a.txt", { type: "text/plain" }));
    expect(res.status).toBe(400);
  });

  it("returns sanitised rows from the model output", async () => {
    const rows = [
      { full_name: " Ana Martín ", fee_amount: 35, paid_at: "2026-12-05", raw_text: "Ana 35 5/12", notes: "", uncertain: false },
      { full_name: "Pepe", fee_amount: 40, paid_at: "5 dic", raw_text: "Pepe 40", notes: null, uncertain: false },
      { full_name: "Bono Uno", fee_amount: 10, paid_at: "2026-12-05", raw_text: "Bono Uno 10", notes: null, uncertain: false },
    ];
    fetchMock.mockResolvedValue(claudeReply(JSON.stringify({ rows })));

    const res = await post(jpeg());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rows).toEqual([
      { full_name: "Ana Martín", fee_amount: 35, paid_at: "2026-12-05", raw_text: "Ana 35 5/12", notes: null, uncertain: false },
      { full_name: "Pepe", fee_amount: null, paid_at: null, raw_text: "Pepe 40", notes: null, uncertain: true },
      { full_name: "Bono Uno", fee_amount: 10, paid_at: "2026-12-05", raw_text: "Bono Uno 10", notes: null, uncertain: false },
    ]);

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
    const sent = JSON.parse(init.body);
    expect(sent.model).toBe("claude-opus-5-5");
    expect(sent.fallbacks).toBe("default");
    expect(sent.output_config.format.type).toBe("json_schema");
    expect(sent.messages[0].content[0].source).toMatchObject({ type: "base64", media_type: "image/jpeg" });
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer sk-ant-test");
  });

  it("omits the fallback for models that do not take it", async () => {
    vi.stubEnv("ANTHROPIC_MODEL", "claude-haiku-5-5");
    fetchMock.mockResolvedValue(claudeReply(JSON.stringify({ rows: [] })));
    const res = await post(jpeg());
    expect(res.status).toBe(200);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.model).toBe("claude-haiku-5-5");
    expect(sent.fallbacks).toBeUndefined();
  });

  it("rejects a refused or truncated reply", async () => {
    fetchMock.mockResolvedValue(claudeReply("", "refusal"));
    const res = await post(jpeg());
    expect(res.status).toBe(502);
  });

  it("maps provider errors to a generic message", async () => {
    fetchMock.mockImplementation(async () => apiError(400));
    const res = await post(jpeg());
    expect(res.status).toBe(502);
  });

  it("reports an overloaded provider as temporary", async () => {
    fetchMock.mockImplementation(async () => apiError(429));
    const res = await post(jpeg());
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/saturado/);
  });
});

describe("POST /api/members/import", () => {
  const inserted: unknown[] = [];
  const updates: unknown[] = [];
  const paymentUpdates: unknown[] = [];
  let current: Array<{ id: number; paid_at: string; expires_at: string }> = [];

  beforeEach(() => {
    inserted.length = 0;
    updates.length = 0;
    paymentUpdates.length = 0;
    current = [{ id: 2, paid_at: "2026-10-01", expires_at: "2026-11-01" }];
    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => ({
        from: (table: string) => {
          let pendingUpdate: Record<string, unknown> | null = null;
          let id: number | null = null;
          const b = {
            insert: (rows: Array<Record<string, unknown>>) => {
              inserted.push({ table, rows });
              return {
                select: async () => ({
                  data: rows.map((r, i) => ({ id: 100 + i, ...r })),
                  error: null,
                }),
                then: (f: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(f),
              };
            },
            select: () => b,
            in: async () => ({ data: current, error: null }),
            update: (v: Record<string, unknown>) => {
              pendingUpdate = v;
              (table === "payments" ? paymentUpdates : updates).push(v);
              return b;
            },
            order: () => b,
            limit: () => b,
            maybeSingle: async () => ({ data: { id: 42 }, error: null }),
            eq: (_c: string, v: number) => {
              id = v;
              return b;
            },
            single: async () => ({ data: { id, ...pendingUpdate }, error: null }),
          };
          return b;
        },
      }),
    }));
  });
  afterEach(() => {
    vi.doUnmock("@/lib/supabase");
    vi.resetModules();
  });

  async function post(rows: unknown[]) {
    const { POST } = await import("@/app/api/members/import/route");
    return POST(new Request("http://localhost/api", { method: "POST", body: JSON.stringify({ rows }) }));
  }

  const renew = { action: "renew", member_id: 2, fee_amount: 35, paid_at: "2026-12-05", expires_at: "2027-01-05" };
  const create = {
    action: "create",
    full_name: "Pedro",
    fee_amount: 30,
    paid_at: "2026-12-05",
    expires_at: "2027-01-05",
    notes: "",
  };

  it("creates and renews, recording one payment each", async () => {
    const res = await post([create, renew]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.created).toHaveLength(1);
    expect(body.updated).toHaveLength(1);
    expect(updates).toEqual([{ fee_amount: 35, paid_at: "2026-12-05", expires_at: "2027-01-05" }]);
    const payments = inserted.find((i) => (i as { table: string }).table === "payments") as {
      rows: unknown[];
    };
    expect(payments.rows).toHaveLength(2);
  });

  it("a correction amends the last payment instead of adding one", async () => {
    const res = await post([{ ...renew, correction: true }]);
    expect(res.status).toBe(200);
    expect(paymentUpdates).toEqual([
      { member_id: 2, fee_amount: 35, paid_at: "2026-12-05", expires_at: "2027-01-05" },
    ]);
    expect(inserted).toHaveLength(0);
  });

  it("skips a renewal already applied", async () => {
    current = [{ id: 2, paid_at: "2026-12-05", expires_at: "2027-01-05" }];
    const res = await post([renew]);
    const body = await res.json();
    expect(body.skipped).toEqual([0]);
    expect(updates).toHaveLength(0);
    expect(inserted).toHaveLength(0);
  });

  it("reports unknown members as failed", async () => {
    const res = await post([create, { ...renew, member_id: 7 }]);
    expect(res.status).toBe(207);
    expect((await res.json()).failed).toEqual([1]);
  });

  it("rejects the same member twice", async () => {
    const res = await post([renew, renew]);
    expect(res.status).toBe(400);
  });

  it("rejects invalid rows", async () => {
    const res = await post([{ ...create, fee_amount: 40 }]);
    expect(res.status).toBe(400);
  });
});
