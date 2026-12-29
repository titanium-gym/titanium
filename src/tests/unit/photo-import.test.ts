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

  it("an earlier close date is always a correction, never a second payment", () => {
    const manual = [{ id: 5, full_name: "Luis Pérez", fee_amount: 30, paid_at: "2026-12-07", expires_at: "2027-01-07" }];
    for (const newPayment of [false, true]) {
      expect(evalOne({ full_name: "Luis Pérez" }, manual, { newPayment })).toMatchObject({
        outcome: "correct",
        canBeNewPayment: false,
        expires_at: "2027-01-05",
      });
    }
  });

  it("refuses a date well before the last payment: it would add a month twice", () => {
    const manual = [{ id: 5, full_name: "Luis Pérez", fee_amount: 30, paid_at: "2026-12-04", expires_at: "2027-01-04" }];
    const e = evalOne({ full_name: "Luis Pérez", paid_at: "2026-11-02" }, manual);
    expect(e.outcome).toBe("error");
    expect(e.errors).toEqual(["Fecha anterior al último pago (04/12/2026): desmárcala o corrígela"]);
  });

  it("lists at most three similar names", () => {
    const many = ["Ana López", "Ana Lorenzo", "Ana Losada", "Ana Lozano", "Ana Luque"].map((full_name, i) => ({
      id: 10 + i, full_name, fee_amount: 30, paid_at: "2026-10-01", expires_at: "2026-11-01",
    }));
    expect(evalOne({ full_name: "Ana L" }, many).warnings).toEqual([
      "Parecido a: Ana López, Ana Lorenzo, Ana Losada y 2 más",
    ]);
  });

  it("an already recorded payment notes a different fee", () => {
    const manual = [{ id: 5, full_name: "Luis Pérez", fee_amount: 35, paid_at: "2026-12-05", expires_at: "2027-01-05" }];
    expect(evalOne({ full_name: "Luis Pérez" }, manual)).toMatchObject({
      outcome: "applied",
      warnings: ["Ya registrado con importe de 35 €"],
    });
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

  describe("from 2027 on", () => {
    const luis = { id: 5, full_name: "Luis Pérez", fee_amount: 30, paid_at: "2026-12-05", expires_at: "2027-01-05" };

    it("expects the new fee without warning, and rejects the old one", () => {
      expect(evalOne({ full_name: "Luis Pérez", fee_amount: 35, paid_at: "2027-01-05" }, [luis])).toMatchObject({
        outcome: "renew",
        warnings: ["Fecha futura"],
      });
      expect(evalOne({ full_name: "Luis Pérez", fee_amount: 40, paid_at: "2027-01-05" }, [luis]).warnings).toContain(
        "Cuota cambia 30 → 40 €"
      );
      expect(evalOne({ full_name: "Luis Pérez", fee_amount: 30, paid_at: "2027-01-05" }, [luis])).toMatchObject({
        outcome: "error",
        errors: ["La cuota en esa fecha es de 35 o 40 €"],
      });
    });

    it("still takes the old fee for a payment made in 2026", () => {
      expect(evalOne({ full_name: "Nuevo", fee_amount: 30, paid_at: "2026-12-31" })).toMatchObject({ outcome: "create" });
      expect(evalOne({ full_name: "Nuevo", fee_amount: 40, paid_at: "2026-12-31" })).toMatchObject({ outcome: "error" });
    });
  });

  describe("bono", () => {
    const bono = { id: 5, full_name: "Luis Pérez", fee_amount: 20, paid_at: "2026-12-01", expires_at: null };
    const line = { full_name: "Luis Pérez", fee_amount: 20 };

    it("creates a member with no expiry", () => {
      expect(evalOne({ full_name: "Nuevo", fee_amount: 20 })).toMatchObject({ outcome: "create", expires_at: "" });
    });

    it("is refused while the monthly fee is running, up to its last day", () => {
      const paid = { ...bono, fee_amount: 30, paid_at: "2026-11-05", expires_at: "2026-12-05" };
      expect(evalOne(line, [paid])).toMatchObject({
        outcome: "error",
        errors: ["Tiene la cuota en vigor hasta el 05/12/2026: no puede pasar a bono"],
      });
      expect(evalOne(line, [{ ...paid, expires_at: "2026-12-04" }])).toMatchObject({
        outcome: "renew",
        warnings: ["Pasa de cuota a bono"],
      });
    });

    it("another bono days later is a new payment, not a correction", () => {
      expect(evalOne(line, [bono])).toMatchObject({ outcome: "renew", expires_at: "", warnings: ["Otro bono desde el 01/12/2026"] });
      expect(evalOne({ ...line, paid_at: "2026-12-01" }, [bono])).toMatchObject({ outcome: "applied" });
      expect(evalOne({ ...line, paid_at: "2026-11-28" }, [bono])).toMatchObject({ outcome: "error" });
    });

    it("a monthly fee after a bono starts a month", () => {
      expect(evalOne({ full_name: "Luis Pérez" }, [bono])).toMatchObject({
        outcome: "renew",
        expires_at: "2027-01-05",
        warnings: ["Pasa de bono a cuota"],
      });
    });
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

  it("flags a new member written on two lines", () => {
    const rows = toReviewRows([extracted({ full_name: "Pedro Sánchez" }), extracted({ full_name: "pedro sanchez" })]);
    const evals = evaluateRows(rows, members, TODAY);
    expect(evals.map((e) => e.outcome)).toEqual(["error", "error"]);
    expect(evals[0].errors).toContain("Alta repetida en otra línea");
    rows[1].include = false;
    expect(evaluateRows(rows, members, TODAY)[0].outcome).toBe("create");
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
      { action: "renew", member_id: 2, correction: false, seen: { paid_at: "2026-10-01", expires_at: "2026-11-01" }, fee_amount: 35, paid_at: "2026-12-05", expires_at: "2027-01-05" },
      { action: "create", full_name: "Pedro Sánchez", notes: "", fee_amount: 30, paid_at: "2026-12-05", expires_at: "2027-01-05" },
      { action: "renew", member_id: 5, correction: true, seen: { paid_at: "2026-12-03", expires_at: "2027-01-03" }, fee_amount: 30, paid_at: "2026-12-05", expires_at: "2027-01-05" },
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
      { full_name: "Pepe", fee_amount: 45, paid_at: "5 dic", raw_text: "Pepe 45", notes: null, uncertain: false },
      { full_name: "Bono Uno", fee_amount: 10, paid_at: "2026-12-05", raw_text: "Bono Uno 10", notes: null, uncertain: false },
    ];
    fetchMock.mockResolvedValue(claudeReply(JSON.stringify({ rows })));

    const res = await post(jpeg());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rows).toEqual([
      { full_name: "Ana Martín", fee_amount: 35, paid_at: "2026-12-05", raw_text: "Ana 35 5/12", notes: null, uncertain: false },
      { full_name: "Pepe", fee_amount: null, paid_at: null, raw_text: "Pepe 45", notes: null, uncertain: true },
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

  it("reads only the answer after a refusal fallback", async () => {
    const rows = [{ full_name: "Ana", fee_amount: 30, paid_at: "2026-12-05", raw_text: "Ana 30", notes: null, uncertain: false }];
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "claude-opus-4-8",
          content: [
            { type: "text", text: '{"rows": [' },
            { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-4-8" }, trigger: { type: "refusal" } },
            { type: "text", text: JSON.stringify({ rows }) },
          ],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: json }
      )
    );
    const res = await post(jpeg());
    expect(res.status).toBe(200);
    expect((await res.json()).rows).toHaveLength(1);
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
  type Row = Record<string, unknown>;
  let db: { members: Row[]; payments: Row[] };
  let failUpdates = false;

  // Minimal in-memory query builder: filters really apply, so conditional updates can miss.
  function fakeClient() {
    return {
      from: (table: "members" | "payments") => {
        const filters: Array<(r: Row) => boolean> = [];
        let op: { kind: "select" } | { kind: "update"; values: Row } | { kind: "insert"; rows: Row[] } = {
          kind: "select",
        };
        let limit = Infinity;
        const run = () => {
          if (op.kind === "insert") {
            const rows = op.rows.map((r, n) => ({ id: 100 + db[table].length + n, ...r }));
            db[table].push(...rows);
            return { data: rows, error: null };
          }
          const hits = db[table].filter((r) => filters.every((f) => f(r)));
          if (op.kind === "update") {
            if (failUpdates && table === "members") return { data: null, error: { message: "boom" } };
            const values = op.values;
            hits.forEach((r) => Object.assign(r, values));
          }
          return { data: hits.slice(0, limit).map((r) => ({ ...r })), error: null };
        };
        const b = {
          select: () => b,
          insert: (rows: Row[]) => ((op = { kind: "insert", rows }), b),
          update: (values: Row) => ((op = { kind: "update", values }), b),
          eq: (c: string, v: unknown) => (filters.push((r) => v !== null && r[c] === v), b),
          is: (c: string, v: null) => (filters.push((r) => r[c] === v), b),
          // PostgREST "eq.null" never matches; is() is required.
          in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), b),
          order: () => b,
          limit: (n: number) => ((limit = n), b),
          single: async () => {
            const { data, error } = run();
            return { data: data?.[0] ?? null, error: error ?? (data?.length ? null : { message: "none" }) };
          },
          maybeSingle: async () => {
            const { data, error } = run();
            return { data: data?.[0] ?? null, error };
          },
          then: (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise.resolve(run()).then(f, r),
        };
        return b;
      },
    };
  }

  beforeEach(() => {
    failUpdates = false;
    db = {
      members: [
        { id: 2, full_name: "Ana Martín", fee_amount: 30, paid_at: "2026-10-01", expires_at: "2026-11-01" },
        { id: 3, full_name: "Luis Gómez", fee_amount: 30, paid_at: "2026-12-03", expires_at: "2027-01-03" },
      ],
      payments: [
        { id: 40, member_id: 2, fee_amount: 30, paid_at: "2026-10-01", expires_at: "2026-11-01" },
        { id: 41, member_id: 3, fee_amount: 30, paid_at: "2026-12-03", expires_at: "2027-01-03" },
      ],
    };
    vi.doMock("@/lib/supabase", () => ({ getSupabaseClient: fakeClient }));
  });
  afterEach(() => {
    vi.doUnmock("@/lib/supabase");
    vi.resetModules();
  });

  async function post(rows: unknown[]) {
    const { POST } = await import("@/app/api/members/import/route");
    return POST(new Request("http://localhost/api", { method: "POST", body: JSON.stringify({ rows }) }));
  }

  const renew = {
    action: "renew",
    member_id: 2,
    seen: { paid_at: "2026-10-01", expires_at: "2026-11-01" },
    fee_amount: 35,
    paid_at: "2026-12-05",
    expires_at: "2027-01-05",
  };
  const correct = {
    action: "renew",
    member_id: 3,
    correction: true,
    seen: { paid_at: "2026-12-03", expires_at: "2027-01-03" },
    fee_amount: 30,
    paid_at: "2026-12-05",
    expires_at: "2027-01-05",
  };
  const create = {
    action: "create",
    full_name: "Pedro Sánchez",
    fee_amount: 30,
    paid_at: "2026-12-05",
    expires_at: "2027-01-05",
    notes: "",
  };
  const member = (id: number) => db.members.find((m) => m.id === id);

  it("creates and renews, recording one payment each", async () => {
    const res = await post([create, renew]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.created).toHaveLength(1);
    expect(body.updated).toHaveLength(1);
    expect(member(2)).toMatchObject({ fee_amount: 35, paid_at: "2026-12-05", expires_at: "2027-01-05" });
    expect(db.members).toHaveLength(3);
    expect(db.payments).toHaveLength(4);
  });

  it("a correction amends the last payment instead of adding one", async () => {
    const res = await post([correct]);
    expect(res.status).toBe(200);
    expect(db.payments).toHaveLength(2);
    expect(db.payments.find((p) => p.id === 41)).toMatchObject({ paid_at: "2026-12-05", expires_at: "2027-01-05" });
  });

  it("skips a renewal already applied", async () => {
    Object.assign(member(2)!, { paid_at: "2026-12-05", expires_at: "2027-01-05" });
    const res = await post([renew]);
    const body = await res.json();
    expect(body.skipped).toEqual([0]);
    expect(body.updated).toHaveLength(0);
    expect(db.payments).toHaveLength(2);
  });

  it("refuses a new member whose name already exists, ignoring case and accents", async () => {
    const res = await post([{ ...create, full_name: "ANA martin" }, create]);
    expect(res.status).toBe(207);
    const body = await res.json();
    expect(body.conflicts).toEqual([expect.objectContaining({ index: 0, reason: "exists", member: expect.objectContaining({ id: 2 }) })]);
    expect(body.created).toHaveLength(1);
    expect(db.members.filter((m) => m.full_name === "ANA martin")).toHaveLength(0);
  });

  it("refuses a renewal of a member changed since review", async () => {
    Object.assign(member(2)!, { paid_at: "2026-12-01", expires_at: "2027-01-01" });
    const res = await post([renew]);
    expect(res.status).toBe(207);
    const body = await res.json();
    expect(body.conflicts).toEqual([
      expect.objectContaining({ index: 0, reason: "changed", member: expect.objectContaining({ paid_at: "2026-12-01" }) }),
    ]);
    expect(member(2)).toMatchObject({ paid_at: "2026-12-01", expires_at: "2027-01-01" });
    expect(db.payments).toHaveLength(2);
  });

  it("does not amend a payment when the correction is refused", async () => {
    Object.assign(member(3)!, { expires_at: "2027-02-03" });
    const res = await post([correct]);
    expect((await res.json()).conflicts).toHaveLength(1);
    expect(db.payments.find((p) => p.id === 41)).toMatchObject({ paid_at: "2026-12-03" });
  });

  it("reports unknown members and update errors as failed", async () => {
    const res = await post([create, { ...renew, member_id: 7 }]);
    expect(res.status).toBe(207);
    expect((await res.json()).failed).toEqual([1]);

    failUpdates = true;
    const res2 = await post([renew]);
    expect(res2.status).toBe(500);
  });

  it("imports bonos once: new, repeated and from an expired fee", async () => {
    db.members.push({ id: 4, full_name: "Eva Ruiz", fee_amount: 20, paid_at: "2026-12-01", expires_at: null });
    const bono = { fee_amount: 20, paid_at: "2026-12-05", expires_at: null };
    const rows = [
      { ...create, ...bono },
      { ...renew, ...bono },
      { ...renew, ...bono, member_id: 4, seen: { paid_at: "2026-12-01", expires_at: null } },
    ];
    expect((await post(rows)).status).toBe(200);
    expect(db.payments.filter((p) => p.fee_amount === 20 && p.expires_at === null)).toHaveLength(3);
    const snapshot = JSON.stringify(db);
    await post(rows);
    expect(JSON.stringify(db)).toBe(snapshot);
  });

  it("rejects a bono for a running fee, or with an expiry", async () => {
    const bono = { ...renew, member_id: 3, seen: correct.seen, fee_amount: 20, expires_at: null };
    expect((await post([bono])).status).toBe(400);
    expect((await post([{ ...create, fee_amount: 20 }])).status).toBe(400);
    expect((await post([{ ...create, expires_at: null }])).status).toBe(400);
  });

  it("rejects the same member or the same new name twice", async () => {
    expect((await post([renew, renew])).status).toBe(400);
    expect((await post([create, { ...create, full_name: "pedro  sanchez" }])).status).toBe(400);
  });

  it("importing the same rows again changes nothing", async () => {
    const rows = [create, renew, correct];
    expect((await post(rows)).status).toBe(200);
    const snapshot = JSON.stringify(db);
    const res = await post(rows);
    expect(res.status).toBe(207);
    const body = await res.json();
    expect(body.skipped).toEqual([1, 2]);
    expect(body.conflicts).toEqual([expect.objectContaining({ index: 0, reason: "exists" })]);
    expect(JSON.stringify(db)).toBe(snapshot);
  });

  it("rejects a renewal dated before the last payment unless it is a correction", async () => {
    const earlier = { ...renew, paid_at: "2026-09-20", expires_at: "2026-12-01" };
    expect((await post([earlier])).status).toBe(400);
    expect((await post([{ ...earlier, correction: true }])).status).toBe(200);
  });

  it("rejects invalid rows and renewals without the reviewed state", async () => {
    expect((await post([{ ...create, fee_amount: 40 }])).status).toBe(400);
    const { seen: _seen, ...noSeen } = renew;
    expect((await post([noSeen])).status).toBe(400);
  });
});
