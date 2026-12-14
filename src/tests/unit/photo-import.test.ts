// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { findNameMatches, normalizeName } from "@/lib/utils/name-match";
import {
  buildReviewRows,
  rowError,
  rowWarnings,
  toImportPayload,
  type MemberRef,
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

const byId = new Map(members.map((m) => [m.id, m]));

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

describe("buildReviewRows", () => {
  it("preselects a single exact match as a renewal, extending from today's payment", () => {
    const [row] = buildReviewRows([extracted({ full_name: "Ana Martín", fee_amount: null })], members);
    expect(row).toMatchObject({
      action: "renew",
      member_id: 2,
      fee_amount: 35, // taken from the member
      expires_at: "2027-01-05",
      include: true,
    });
  });

  it("keeps prepaid time when the member had not expired yet", () => {
    const [row] = buildReviewRows([extracted({ full_name: "Ana Martínez Ruiz" })], members);
    // Pays on 5/12 for an expiry on 10/12: keeps the 5 days left.
    expect(row).toMatchObject({ action: "renew", expires_at: "2027-01-10" });
  });

  it("creates unknown members", () => {
    const [row] = buildReviewRows([extracted({ full_name: "Pedro Sánchez" })], members);
    expect(row).toMatchObject({ action: "create", member_id: null, expires_at: "2027-01-05" });
  });

  it("excludes a payment already recorded", () => {
    const [row] = buildReviewRows(
      [extracted({ full_name: "José García López", paid_at: "2026-11-02" })],
      members
    );
    expect(row).toMatchObject({ alreadyApplied: true, include: false });
  });

  it("treats a similar but not exact name as a new member, with a warning", () => {
    const [row] = buildReviewRows([extracted({ full_name: "Jose Garcia" })], members);
    expect(row).toMatchObject({ action: "create", member_id: null, candidateIds: [1] });
    expect(rowWarnings(row, byId, "2026-12-05")).toEqual(["Parecido a: José García López"]);
  });

  it("leaves homonyms for the reviewer to pick", () => {
    const twins = [...members, { ...members[1], id: 9 }];
    const rows = buildReviewRows([extracted({ full_name: "Ana Martín" })], twins);
    expect(rows[0]).toMatchObject({ action: "renew", member_id: null });
    expect(rowError(rows[0], rows)).toBe("Elige el socio");
  });

  it("never imports 10 € pass lines", () => {
    const rows = buildReviewRows([extracted({ full_name: "Pedro Sánchez", fee_amount: 10 })], members);
    expect(rows[0]).toMatchObject({ pass: true, include: false });
    expect(() => toImportPayload(rows)).not.toThrow();
    expect(toImportPayload(rows)).toEqual([]);
  });

  it("warns about fee changes, recent payments and odd dates", () => {
    const [feeChange] = buildReviewRows([extracted({ full_name: "Ana Martín", fee_amount: 30 })], members);
    expect(rowWarnings(feeChange, byId, "2026-12-05")).toEqual(["Cuota cambia 35 → 30 €"]);

    const [recent] = buildReviewRows(
      [extracted({ full_name: "José García López", paid_at: "2026-11-15" })],
      members
    );
    expect(rowWarnings(recent, byId, "2026-12-05")).toEqual(["Corrige el pago del 02/11/2026"]);

    const [future] = buildReviewRows([extracted({ full_name: "Nuevo Uno", paid_at: "2026-12-20" })], members);
    expect(rowWarnings(future, byId, "2026-12-05")).toEqual(["Fecha futura"]);

    const [old] = buildReviewRows([extracted({ full_name: "Nuevo Dos", paid_at: "2026-09-01" })], members);
    expect(rowWarnings(old, byId, "2026-12-05")).toEqual(["Fecha antigua"]);
  });

  it("treats the same payment recorded days later as a correction (3/12 → 5/12 expires 5/1)", () => {
    const manual = [{ id: 5, full_name: "Luis Pérez", fee_amount: 30, paid_at: "2026-12-03", expires_at: "2027-01-03" }];
    const rows = buildReviewRows([extracted({ full_name: "Luis Pérez", paid_at: "2026-12-05" })], manual);
    expect(rows[0]).toMatchObject({ action: "correct", member_id: 5, expires_at: "2027-01-05" });
    expect(toImportPayload(rows)[0]).toMatchObject({ action: "renew", correction: true });
  });

  it("a correction keeps prepaid days already carried by the expiry", () => {
    // Paid 3/12 while still valid until 10/12 → expiry 10/1, not derived from the date.
    const manual = [{ id: 5, full_name: "Luis Pérez", fee_amount: 30, paid_at: "2026-12-03", expires_at: "2027-01-10" }];
    const [row] = buildReviewRows([extracted({ full_name: "Luis Pérez", paid_at: "2026-12-05" })], manual);
    expect(row).toMatchObject({ action: "correct", expires_at: "2027-01-10" });
  });

  it("flags rows that need a decision", () => {
    const rows = buildReviewRows(
      [extracted({ full_name: "Pedro Sánchez", fee_amount: null, paid_at: null })],
      members
    );
    expect(rowError(rows[0], rows)).toBe("Falta la cuota");
  });

  it("rejects the same member renewed twice", () => {
    const rows = buildReviewRows(
      [extracted({ full_name: "Ana Martín" }), extracted({ full_name: "ana martin" })],
      members
    );
    expect(rowError(rows[0], rows)).toBe("Socio repetido");
  });

  it("builds the payload from included rows", () => {
    const rows = buildReviewRows(
      [extracted({ full_name: "Ana Martín" }), extracted({ full_name: "Pedro Sánchez", notes: "nuevo" })],
      members
    );
    expect(toImportPayload(rows)).toEqual([
      {
        action: "renew",
        member_id: 2,
        correction: false,
        fee_amount: 30,
        paid_at: "2026-12-05",
        expires_at: "2027-01-05",
      },
      {
        action: "create",
        full_name: "Pedro Sánchez",
        fee_amount: 30,
        paid_at: "2026-12-05",
        expires_at: "2027-01-05",
        notes: "nuevo",
      },
    ]);
  });
});

describe("POST /api/members/import/extract", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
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

  const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff])], "a.jpg", { type: "image/jpeg" });

  it("returns 503 when no API key is configured", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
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
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ rows }) }] }],
        }),
        { status: 200 }
      )
    );

    const res = await post(jpeg());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rows).toEqual([
      { full_name: "Ana Martín", fee_amount: 35, paid_at: "2026-12-05", raw_text: "Ana 35 5/12", notes: null, uncertain: false },
      { full_name: "Pepe", fee_amount: null, paid_at: null, raw_text: "Pepe 40", notes: null, uncertain: true },
      { full_name: "Bono Uno", fee_amount: 10, paid_at: "2026-12-05", raw_text: "Bono Uno 10", notes: null, uncertain: false },
    ]);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    const sent = JSON.parse(init.body);
    expect(sent.store).toBe(false);
    expect(sent.text.format.strict).toBe(true);
    expect(init.headers.Authorization).toBe("Bearer sk-test");
  });

  it("maps provider errors to a generic message", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 500 }));
    const res = await post(jpeg());
    expect(res.status).toBe(502);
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
