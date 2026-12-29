// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/require-auth", () => ({
  requireAuth: vi.fn().mockResolvedValue({ user: { email: "test@test.com" } }),
}));

const singleMock = vi.fn();
const inMock = vi.fn();
const insertMock = vi.fn().mockResolvedValue({ error: null });
const updateMock = vi.fn();
const maybeSingleMock = vi.fn();

const builder = {
  select: () => builder,
  update: (values: unknown) => {
    updateMock(values);
    return builder;
  },
  eq: () => builder,
  order: () => builder,
  limit: () => builder,
  maybeSingle: maybeSingleMock,
  in: inMock,
  single: singleMock,
  insert: insertMock,
};

vi.mock("@/lib/supabase", () => ({
  getSupabaseClient: vi.fn(() => ({ from: () => builder })),
}));

const { PUT } = await import("@/app/api/members/[id]/route");
const { POST } = await import("@/app/api/members/bulk-renew/route");

function jsonRequest(method: string, body: unknown) {
  return new Request("http://localhost/api", { method, body: JSON.stringify(body) });
}

const put = (body: unknown) =>
  PUT(jsonRequest("PUT", body), { params: Promise.resolve({ id: "1" }) });

const member = (id: number) => ({
  id,
  fee_amount: 30,
  paid_at: "2025-02-01",
  expires_at: "2025-03-01",
});

describe("PUT /api/members/[id] payment history", () => {
  beforeEach(() => {
    singleMock.mockReset();
    maybeSingleMock.mockReset();
    insertMock.mockClear();
    updateMock.mockClear();
  });

  it("does not record a payment when paid_at is unchanged", async () => {
    singleMock
      .mockResolvedValueOnce({ data: { fee_amount: 30, paid_at: "2025-02-01", expires_at: "2025-03-01" }, error: null })
      .mockResolvedValueOnce({ data: member(1), error: null });

    const res = await put({ paid_at: "2025-02-01", notes: "typo fixed" });

    expect(res.status).toBe(200);
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("records a payment when a member is renewed again on the same day", async () => {
    singleMock
      .mockResolvedValueOnce({ data: { fee_amount: 30, paid_at: "2025-02-01", expires_at: "2025-03-01" }, error: null })
      .mockResolvedValueOnce({
        data: { ...member(1), expires_at: "2025-04-01" },
        error: null,
      });

    await put({ paid_at: "2025-02-01", expires_at: "2025-04-01" });

    expect(insertMock).toHaveBeenCalledOnce();
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({ member_id: 1, paid_at: "2025-02-01", expires_at: "2025-04-01" })
    );
    expect(maybeSingleMock).not.toHaveBeenCalled();
  });

  it("does not record a payment when only the expiry is adjusted", async () => {
    singleMock
      .mockResolvedValueOnce({ data: { fee_amount: 30, paid_at: "2025-02-01", expires_at: "2025-03-01" }, error: null })
      .mockResolvedValueOnce({ data: { ...member(1), expires_at: "2025-03-05" }, error: null });

    await put({ paid_at: "2025-02-01", expires_at: "2025-03-05" });

    expect(insertMock).not.toHaveBeenCalled();
    expect(maybeSingleMock).not.toHaveBeenCalled();
  });

  it("records a payment when paid_at changes", async () => {
    singleMock
      .mockResolvedValueOnce({ data: { fee_amount: 30, paid_at: "2025-01-01", expires_at: "2025-02-01" }, error: null })
      .mockResolvedValueOnce({ data: member(1), error: null });

    await put({ paid_at: "2025-02-01", expires_at: "2025-03-01" });

    expect(insertMock).toHaveBeenCalledOnce();
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({ member_id: 1, paid_at: "2025-02-01" })
    );
  });

  it("amends the last payment when paid_at is only corrected", async () => {
    singleMock
      .mockResolvedValueOnce({ data: { fee_amount: 30, paid_at: "2025-01-30", expires_at: "2025-02-28" }, error: null })
      .mockResolvedValueOnce({ data: member(1), error: null });
    maybeSingleMock.mockResolvedValueOnce({ data: { id: 7 }, error: null });

    await put({ paid_at: "2025-02-01", expires_at: "2025-03-01" });

    expect(insertMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ member_id: 1, paid_at: "2025-02-01", expires_at: "2025-03-01" })
    );
  });

  it("records a payment when a corrected date has no payment to amend", async () => {
    singleMock
      .mockResolvedValueOnce({ data: { fee_amount: 30, paid_at: "2025-01-30", expires_at: "2025-02-28" }, error: null })
      .mockResolvedValueOnce({ data: member(1), error: null });
    maybeSingleMock.mockResolvedValueOnce({ data: null, error: null });

    await put({ paid_at: "2025-02-01", expires_at: "2025-03-01" });

    expect(insertMock).toHaveBeenCalledOnce();
  });

  it("skips the lookup when paid_at is not sent", async () => {
    singleMock.mockResolvedValueOnce({ data: member(1), error: null });

    await put({ notes: "only notes" });

    expect(singleMock).toHaveBeenCalledOnce();
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the member does not exist", async () => {
    singleMock.mockResolvedValueOnce({ data: null, error: { message: "no rows" } });

    const res = await put({ paid_at: "2025-02-01" });

    expect(res.status).toBe(404);
  });
});

describe("PUT /api/members/[id] fees and bonos", () => {
  // The update echoes the row it would leave behind.
  function stored(current: Record<string, unknown>) {
    singleMock
      .mockResolvedValueOnce({ data: current, error: null })
      .mockImplementationOnce(async () => ({ data: { id: 1, ...current, ...updateMock.mock.lastCall![0] }, error: null }));
  }
  const fee = { fee_amount: 35, paid_at: "2026-12-10", expires_at: "2027-01-10" };
  const bono = { fee_amount: 20, paid_at: "2027-01-05", expires_at: null };

  beforeEach(() => {
    singleMock.mockReset();
    maybeSingleMock.mockReset();
    insertMock.mockClear();
    updateMock.mockClear();
  });

  it("a renewal after the change moves the member to the same tier at the new fee", async () => {
    stored(fee);
    const res = await put({ paid_at: "2027-01-10", expires_at: "2027-02-10" });
    expect(res.status).toBe(200);
    expect(insertMock).toHaveBeenCalledWith({ member_id: 1, fee_amount: 40, paid_at: "2027-01-10", expires_at: "2027-02-10" });
  });

  it("rejects an amount that is not in force on the payment date", async () => {
    stored(fee);
    expect((await put({ fee_amount: 40 })).status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("does not turn a member with the fee running into a bono", async () => {
    stored(fee);
    const res = await put({ fee_amount: 20, paid_at: "2027-01-10", expires_at: null });
    expect(res.status).toBe(409);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("turns an expired member into a bono, keeping the old payment", async () => {
    stored(fee);
    const res = await put({ fee_amount: 20, paid_at: "2027-01-11", expires_at: null });
    expect(res.status).toBe(200);
    expect(insertMock).toHaveBeenCalledWith({ member_id: 1, fee_amount: 20, paid_at: "2027-01-11", expires_at: null });
  });

  it("starting a monthly fee days after a bono adds a payment", async () => {
    stored(bono);
    await put({ fee_amount: 35, paid_at: "2027-01-08", expires_at: "2027-02-08" });
    expect(insertMock).toHaveBeenCalledOnce();
    expect(maybeSingleMock).not.toHaveBeenCalled();
  });

  it("switching a bono to a fee on the same date fixes that payment", async () => {
    stored(bono);
    maybeSingleMock.mockResolvedValueOnce({ data: { id: 7 }, error: null });
    await put({ fee_amount: 35, paid_at: "2027-01-05", expires_at: "2027-02-05" });
    expect(insertMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenLastCalledWith(expect.objectContaining({ fee_amount: 35, expires_at: "2027-02-05" }));
  });

  it("a monthly fee needs an expiry", async () => {
    stored(bono);
    expect((await put({ fee_amount: 35 })).status).toBe(400);
  });

  it("editing the notes of a bono records nothing", async () => {
    stored(bono);
    expect((await put({ ...bono, notes: "x" })).status).toBe(200);
    expect(insertMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/members/bulk-renew", () => {
  const renew = () => POST(jsonRequest("POST", { ids: ["1", "2"] }));

  beforeEach(() => {
    singleMock.mockReset();
    insertMock.mockClear();
    inMock.mockResolvedValue({
      data: [
        { id: 1, fee_amount: 30, paid_at: "2025-02-01", expires_at: "2025-03-01" },
        { id: 2, fee_amount: 30, paid_at: "2025-02-01", expires_at: "2025-03-01" },
      ],
      error: null,
    });
  });

  it("returns 200 and records every payment when all succeed", async () => {
    singleMock
      .mockResolvedValueOnce({ data: member(1), error: null })
      .mockResolvedValueOnce({ data: member(2), error: null });

    const res = await renew();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ failedIds: [] });
    expect(insertMock.mock.calls[0][0]).toHaveLength(2);
  });

  it("records payments for the renewed members on partial failure", async () => {
    singleMock
      .mockResolvedValueOnce({ data: member(1), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "boom" } });

    const res = await renew();
    const body = await res.json();

    expect(res.status).toBe(207);
    expect(body.failedIds).toEqual(["2"]);
    expect(body.updated).toHaveLength(1);
    expect(insertMock.mock.calls[0][0]).toEqual([
      expect.objectContaining({ member_id: 1 }),
    ]);
  });

  describe("from 2027 on", () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: new Date("2027-01-10T10:00:00Z") });
      updateMock.mockClear();
      singleMock.mockResolvedValue({ data: member(1), error: null });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("raises old fees once, and bonos stay at 20 € with no expiry", async () => {
      inMock.mockResolvedValue({
        data: [
          { id: 1, fee_amount: 30, paid_at: "2026-12-10", expires_at: "2027-01-10" },
          { id: 2, fee_amount: 35, paid_at: "2026-12-10", expires_at: "2027-01-10" },
          { id: 3, fee_amount: 35, paid_at: "2027-01-02", expires_at: "2027-02-02" },
          { id: 4, fee_amount: 20, paid_at: "2027-01-02", expires_at: null },
        ],
        error: null,
      });
      await renew();
      expect(updateMock.mock.calls.map(([v]) => [v.fee_amount, v.expires_at])).toEqual([
        [35, "2027-02-10"],
        [40, "2027-02-10"],
        [35, "2027-03-02"],
        [20, null],
      ]);
    });
  });

  it("returns 500 without recording payments when all fail", async () => {
    singleMock.mockResolvedValue({ data: null, error: { message: "boom" } });

    const res = await renew();

    expect(res.status).toBe(500);
    expect(insertMock).not.toHaveBeenCalled();
  });
});
