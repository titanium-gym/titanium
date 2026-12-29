import { test, expect, type Page } from "@playwright/test";
import { HIGH_FEE, LOW_FEE, mockExtractedRows, setupApiMocks, setupImportMocks } from "./fixtures/setup-mocks";

// 1x1 PNG: enough for the browser to decode and re-encode before upload.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

async function upload(page: Page) {
  await page.getByRole("button", { name: "Importar foto" }).click();
  await page
    .getByTestId("import-photo-input")
    .setInputFiles({ name: "notas.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByRole("heading", { name: "Revisar importación" })).toBeVisible();
}

const state = (row: import("@playwright/test").Locator) => row.getByTestId("import-row-state").first();

test.describe("Photo import · desktop", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await setupImportMocks(page);
    await page.goto("/dashboard/socios");
  });

  test("evaluates each line and blocks import while there are errors", async ({ page }) => {
    await upload(page);
    await expect(page.getByTestId("import-review-table")).toBeVisible();
    const rows = page.getByTestId("import-row");
    await expect(rows).toHaveCount(2);

    await expect(state(rows.nth(0))).toHaveAttribute("data-state", "renew");
    await expect(state(rows.nth(1))).toHaveAttribute("data-state", "error");
    await expect(rows.nth(1)).toContainText("Falta el importe");
    await expect(rows.nth(1).getByTestId("import-row-note")).toHaveText("Nota de lectura: Importe tachado e ilegible");
    await expect(page.getByRole("button", { name: /^Importar \d/ })).toBeDisabled();
  });

  test("edits need Comprobar before importing, then confirm saves", async ({ page }) => {
    await upload(page);
    const rows = page.getByTestId("import-row");
    await rows.nth(1).getByLabel("Importe").selectOption(String(HIGH_FEE));

    await expect(state(rows.nth(1))).toHaveAttribute("data-state", "stale");
    await expect(page.getByTestId("import-summary")).toContainText("pulsa Comprobar");
    await expect(page.getByRole("button", { name: /^Importar \d/ })).toBeDisabled();

    await page.getByRole("button", { name: "Comprobar", exact: true }).click();
    await expect(state(rows.nth(1))).toHaveAttribute("data-state", "create");
    await page.getByRole("button", { name: "Importar 2" }).click();
    await expect(page.getByTestId("import-summary")).toContainText("Se harán 1 renovación, 1 alta. ¿Confirmas?");

    const request = page.waitForRequest((r) => r.url().endsWith("/api/members/import") && r.method() === "POST");
    await page.getByRole("button", { name: "Confirmar" }).click();
    const sent = (await request).postDataJSON() as { rows: Array<Record<string, unknown>> };
    expect(sent.rows).toEqual([
      expect.objectContaining({
        action: "renew",
        member_id: 3,
        fee_amount: LOW_FEE,
        correction: false,
        seen: expect.objectContaining({ paid_at: expect.any(String), expires_at: expect.any(String) }),
      }),
      expect.objectContaining({ action: "create", full_name: "Laura Nueva", fee_amount: HIGH_FEE }),
    ]);

    await expect(page.getByText("Importación completada: 1 alta, 1 renovación")).toBeVisible();
    await page.getByLabel("Buscar socio por nombre").fill("Laura");
    await expect(page.getByText("Laura Nueva").filter({ visible: true }).first()).toBeVisible();
  });

  test("a new member created meanwhile comes back to review as a renewal", async ({ page }) => {
    const laura = {
      id: 777,
      full_name: "Laura Nueva",
      fee_amount: 35,
      paid_at: "2026-09-01",
      expires_at: "2026-10-01",
      notes: null,
      created_at: "",
      updated_at: "",
    };
    await page.route("**/api/members/import", async (route) => {
      const { rows } = route.request().postDataJSON() as { rows: Array<{ action: string }> };
      const index = rows.findIndex((r) => r.action === "create");
      await route.fulfill({
        status: 207,
        contentType: "application/json",
        body: JSON.stringify({
          created: [],
          updated: [],
          skipped: [],
          failed: [],
          conflicts: index === -1 ? [] : [{ index, reason: "exists", member: laura }],
        }),
      });
    });

    await upload(page);
    const rows = page.getByTestId("import-row");
    await rows.nth(1).getByLabel("Importe").selectOption(String(HIGH_FEE));
    await page.getByRole("button", { name: "Comprobar", exact: true }).click();
    await expect(state(rows.nth(1))).toHaveAttribute("data-state", "create");
    await page.getByRole("button", { name: "Importar 2" }).click();
    await page.getByRole("button", { name: "Confirmar" }).click();

    await expect(page.getByTestId("import-notice")).toContainText("ha cambiado desde la revisión");
    await expect(rows).toHaveCount(1);
    await expect(state(rows.nth(0))).toHaveAttribute("data-state", "stale");
    await page.getByRole("button", { name: "Comprobar", exact: true }).click();
    await expect(state(rows.nth(0))).toHaveAttribute("data-state", "renew");
    await expect(page.getByTestId("import-notice")).toHaveCount(0);
  });

  test("10 € pass lines are shown but never imported", async ({ page }) => {
    await page.unroute("**/api/members/import/extract");
    await setupImportMocks(page, [
      mockExtractedRows[0],
      { ...mockExtractedRows[1], full_name: "Bono Diez", fee_amount: 10, uncertain: false },
    ]);
    await upload(page);
    await expect(state(page.getByTestId("import-row").nth(1))).toHaveAttribute("data-state", "pass");
    await expect(page.getByRole("button", { name: "Importar 1" })).toBeEnabled();
  });

  test("a 20 € line is imported as a bono with no expiry", async ({ page }) => {
    await page.unroute("**/api/members/import/extract");
    await setupImportMocks(page, [{ ...mockExtractedRows[1], full_name: "Eva Bono", fee_amount: 20, uncertain: false }]);
    await upload(page);
    await expect(state(page.getByTestId("import-row").first())).toHaveAttribute("data-state", "create");
    await page.getByRole("button", { name: "Importar 1" }).click();
    const request = page.waitForRequest((r) => r.url().endsWith("/api/members/import") && r.method() === "POST");
    await page.getByRole("button", { name: "Confirmar" }).click();
    expect((await request).postDataJSON().rows).toEqual([
      expect.objectContaining({ action: "create", fee_amount: 20, expires_at: null }),
    ]);
  });

  test("filters show only the lines to review", async ({ page }) => {
    await upload(page);
    await page.getByRole("button", { name: /^Revisar/ }).click();
    await expect(page.getByTestId("import-row")).toHaveCount(1);
    await expect(page.getByTestId("import-row").first()).toContainText("Falta el importe");
  });
});

test.describe("Photo import · mobile", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await setupImportMocks(page);
    await page.goto("/dashboard/socios");
  });

  test("shows a compact list that expands to edit a line", async ({ page }) => {
    await upload(page);
    await expect(page.getByTestId("import-review-list")).toBeVisible();
    const rows = page.getByTestId("import-row");
    await expect(rows.nth(1)).toContainText("Laura Nueva");
    await expect(rows.nth(1).getByLabel("Importe")).toHaveCount(0);

    await rows.nth(1).getByRole("button", { expanded: false }).click();
    await rows.nth(1).getByLabel("Importe").selectOption(String(LOW_FEE));
    await page.getByRole("button", { name: "Comprobar", exact: true }).click();
    await expect(state(rows.nth(1))).toHaveAttribute("data-state", "create");
    await expect(page.getByRole("button", { name: "Importar 2" })).toBeEnabled();
  });
});

test.describe("Photo import · photo source", () => {
  const open = async (page: Page) => {
    await setupApiMocks(page);
    await setupImportMocks(page);
    await page.goto("/dashboard/socios");
    await page.getByRole("button", { name: "Importar foto" }).click();
  };

  const upload = (page: Page) => page.getByRole("button", { name: "Subir foto" });
  const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

  // iPhones and computers show their own options, so nothing must force the camera.
  for (const [device, use] of [
    ["iPhone", { ...phone, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1" }],
    ["computer", {}],
  ] as const) {
    test.describe(device, () => {
      test.use(use);
      test("one button opens the system picker", async ({ page }) => {
        await open(page);
        const chooserPromise = page.waitForEvent("filechooser");
        await upload(page).click();
        const chooser = await chooserPromise;
        expect(await chooser.element().getAttribute("capture")).toBeNull();
        await chooser.setFiles({ name: "notas.png", mimeType: "image/png", buffer: PNG });
        await expect(page.getByRole("heading", { name: "Revisar importación" })).toBeVisible();
      });
    });
  }

  test.describe("Android", () => {
    test.use({ ...phone, userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36" });

    for (const [name, capture] of [["Hacer foto", "environment"], ["Elegir de la galería", null]] as const) {
      test(`the button offers "${name}"`, async ({ page }) => {
        await open(page);
        await upload(page).click();
        const chooserPromise = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name }).click();
        const chooser = await chooserPromise;
        expect(await chooser.element().getAttribute("capture")).toBe(capture);
        await chooser.setFiles({ name: "notas.png", mimeType: "image/png", buffer: PNG });
        await expect(page.getByRole("heading", { name: "Revisar importación" })).toBeVisible();
      });
    }
  });
});
