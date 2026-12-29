/**
 * Playwright hook for intercepting API calls during E2E tests
 * Replaces real API calls with mocked responses to avoid touching production database
 */

import { Page } from "@playwright/test";
import { mockMembers, mockPayments } from "./mock-data";
import { feeTiersFor } from "../../../lib/utils/fees";

function today(): string {
  return new Date().toISOString().split("T")[0];
}

function nextMonth(): string {
  const d = new Date();
  d.setMonth(d.getMonth() + 1);
  return d.toISOString().split("T")[0];
}

/**
 * Setup API mocks for a test page
 * Intercepts /api/members calls and returns mock data
 */
export async function setupApiMocks(page: Page) {
  // Intercept individual member routes: /api/members/:id and /api/members/:id/renew
  // NOTE: Playwright routes are LIFO — register general routes first, specific routes last
  await page.route("**/api/members/**", async (route) => {
    const request = route.request();
    const url = request.url();
    const method = request.method();

    if (url.match(/\/api\/members\/\d+\/payments$/)) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPayments),
      });
      return;
    }

    if (url.includes("/bulk-renew")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ updated: [mockMembers[0]] }),
      });
      return;
    }

    if (url.includes("/renew")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true, expires_at: nextMonth() }),
      });
      return;
    }

    // /api/members/:id
    const member = {
      ...mockMembers[0],
      paid_at: today(),
      expires_at: nextMonth(),
    };

    if (method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(member),
      });
    } else if (method === "PUT" || method === "PATCH") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ...member, full_name: "Socio Actualizado" }),
      });
    } else if (method === "DELETE") {
      await route.fulfill({ status: 204 });
    } else {
      await route.continue();
    }
  });

  // Intercept the members list/create route: /api/members (exact)
  await page.route("**/api/members", async (route) => {
    const request = route.request();
    const method = request.method();

    if (method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockMembers),
      });
    } else if (method === "POST") {
      const newMember = {
        id: 999,
        full_name: "Nuevo Socio",
        fee_amount: 30,
        paid_at: today(),
        expires_at: nextMonth(),
        notes: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify(newMember),
      });
    } else {
      await route.continue();
    }
  });

  // Register purge route LAST so it takes priority over the catch-all above (Playwright is LIFO)
  await page.route("**/api/members/purge**", async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ members: [mockMembers[0], mockMembers[1]], count: 2 }),
      });
    } else if (method === "POST") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ deleted: 2 }),
      });
    } else {
      await route.continue();
    }
  });
}

/**
 * Photo import: canned model output and import result.
 * Registered separately so tests can override the extract response.
 */
/** Fees in force today, whichever side of the 2027 change the tests run on. */
export const [LOW_FEE, HIGH_FEE] = feeTiersFor(today());

export const mockExtractedRows = [
  { full_name: "Socio 003", fee_amount: LOW_FEE, paid_at: today(), raw_text: `Socio 003 ${LOW_FEE}`, notes: null, uncertain: false },
  { full_name: "Laura Nueva", fee_amount: null, paid_at: today(), raw_text: "Laura Nueva ¿?", notes: "Importe tachado e ilegible", uncertain: true },
];

export async function setupImportMocks(page: Page, rows: unknown[] = mockExtractedRows) {
  await page.route("**/api/members/import", async (route) => {
    const payload = route.request().postDataJSON() as { rows: Array<Record<string, unknown>> };
    const created = payload.rows
      .filter((r) => r.action === "create")
      .map((r, i) => ({ id: 900 + i, ...r, notes: null, created_at: "", updated_at: "" }));
    const updated = payload.rows
      .filter((r) => r.action === "renew")
      .map((r) => ({ ...mockMembers.find((m) => m.id === r.member_id), ...r }));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ created, updated, skipped: [], failed: [] }),
    });
  });
  await page.route("**/api/members/import/extract", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ rows }),
    });
  });
}

/**
 * Disable API mocks (use real API)
 */
export async function disableApiMocks(page: Page) {
  await page.unroute("**/api/members/import/extract");
  await page.unroute("**/api/members/import");
  await page.unroute("**/api/members/purge**");
  await page.unroute("**/api/members/**");
  await page.unroute("**/api/members");
}

