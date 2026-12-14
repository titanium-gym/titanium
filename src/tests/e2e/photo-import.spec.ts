import { test, expect } from "@playwright/test";
import { mockExtractedRows, setupApiMocks, setupImportMocks } from "./fixtures/setup-mocks";

// 1x1 PNG: enough for the browser to decode and re-encode before upload.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

test.describe("Importar pagos desde foto", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await setupImportMocks(page);
    await page.goto("/dashboard/socios");
  });

  async function upload(page: import("@playwright/test").Page) {
    await page.getByRole("button", { name: "Importar foto" }).click();
    await page
      .getByTestId("import-photo-input")
      .setInputFiles({ name: "notas.png", mimeType: "image/png", buffer: PNG });
    await expect(page.getByTestId("import-review-table")).toBeVisible();
  }

  test("matches existing members and blocks rows with missing data", async ({ page }) => {
    await upload(page);
    const rows = page.getByTestId("import-row");
    await expect(rows).toHaveCount(2);

    // Existing member preselected for renewal
    await expect(rows.nth(0).getByLabel("Acción", { exact: true })).toHaveValue("renew");
    await expect(rows.nth(0).getByLabel("Socio", { exact: true })).toHaveValue("3");

    // Unknown member: new, fee unreadable
    await expect(rows.nth(1).getByLabel("Acción", { exact: true })).toHaveValue("create");
    await expect(rows.nth(1)).toContainText("Falta la cuota");
    await expect(page.getByRole("button", { name: /^Guardar/ })).toBeDisabled();
  });

  test("saves the reviewed rows and updates the table", async ({ page }) => {
    await upload(page);
    const rows = page.getByTestId("import-row");
    await rows.nth(1).getByLabel("Cuota").selectOption("35");

    const request = page.waitForRequest(
      (r) => r.url().endsWith("/api/members/import") && r.method() === "POST"
    );
    await page.getByRole("button", { name: "Guardar 2" }).click();
    const sent = (await request).postDataJSON() as { rows: Array<Record<string, unknown>> };
    expect(sent.rows).toEqual([
      expect.objectContaining({ action: "renew", member_id: 3, fee_amount: 30 }),
      expect.objectContaining({ action: "create", full_name: "Laura Nueva", fee_amount: 35 }),
    ]);

    await expect(page.getByText("Importación completada: 1 altas, 1 renovaciones")).toBeVisible();
    await expect(page.getByTestId("import-review-table")).toBeHidden();
    await page.getByLabel("Buscar socio por nombre").fill("Laura");
    await expect(page.getByText("Laura Nueva").filter({ visible: true }).first()).toBeVisible();
  });

  test("excluded rows are not sent", async ({ page }) => {
    await upload(page);
    await page.getByLabel("Incluir Laura Nueva").uncheck();
    await expect(page.getByRole("button", { name: "Guardar 1" })).toBeEnabled();
  });

  test("10 € pass lines are shown but never imported", async ({ page }) => {
    await page.unroute("**/api/members/import/extract");
    await setupImportMocks(page, [
      ...mockExtractedRows,
      { ...mockExtractedRows[1], full_name: "Bono Diez", fee_amount: 10, raw_text: "Bono Diez 10", uncertain: false },
    ]);
    await upload(page);
    const pass = page.getByTestId("import-row").nth(2);
    await expect(pass).toContainText("no se importa");
    await expect(pass.getByLabel("Incluir Bono Diez")).toBeDisabled();
    await expect(pass.getByLabel("Incluir Bono Diez")).not.toBeChecked();
  });
});
