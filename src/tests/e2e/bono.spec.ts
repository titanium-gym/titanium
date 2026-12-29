import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks } from "./fixtures/setup-mocks";

/** Server-side mock data: Socio 050 has a bono, Socio 001 is expired, Socio 006 is active. */
test.describe("Bono", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await page.goto("/dashboard/socios");
  });

  const find = (page: Page, name: string) => page.getByLabel("Buscar socio por nombre").fill(name);
  const sent = (page: Page, method: string) => page.waitForRequest((r) => r.method() === method && r.url().includes("/api/members"));

  test("new member: the check sets 20 € and removes the expiry", async ({ page }) => {
    await page.getByRole("button", { name: "Nuevo socio" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Nombre completo").fill("Eva Bono");
    await dialog.getByRole("checkbox").click();
    await expect(dialog.getByLabel("Vencimiento")).toHaveCount(0);
    await expect(dialog.getByLabel("Cuota")).toHaveCount(0);

    const request = sent(page, "POST");
    await dialog.getByRole("button", { name: "Guardar" }).click();
    expect((await request).postDataJSON()).toMatchObject({ full_name: "Eva Bono", fee_amount: 20, expires_at: null });
  });

  test("the fees offered follow the payment date", async ({ page }) => {
    await page.getByRole("button", { name: "Nuevo socio" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Fecha de pago").fill("2026-12-31");
    await dialog.getByLabel("Cuota").click();
    await expect(page.getByRole("option")).toHaveText(["30 €", "35 €"]);
    await page.getByRole("option", { name: "35 €" }).click();
    await dialog.getByLabel("Fecha de pago").fill("");
    await dialog.getByLabel("Fecha de pago").fill("2027-01-01");
    await expect(dialog.getByLabel("Cuota")).toContainText("40");
    await dialog.getByLabel("Cuota").click();
    await expect(page.getByRole("option")).toHaveText(["35 €", "40 €"]);
  });

  test("not available while the monthly fee is running", async ({ page }) => {
    await find(page, "Socio 006");
    await page.getByRole("button", { name: "Editar Socio 006" }).filter({ visible: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("checkbox")).toBeDisabled();
    await expect(dialog).toContainText("tiene la cuota en vigor hasta el");
  });

  test("an expired member can switch, and undoing restores the form", async ({ page }) => {
    await find(page, "Socio 001");
    await page.getByRole("button", { name: "Editar Socio 001" }).filter({ visible: true }).click();
    const dialog = page.getByRole("dialog");
    const paidAt = await dialog.getByLabel("Fecha de pago").inputValue();
    const expiresAt = await dialog.getByLabel("Vencimiento").inputValue();
    await dialog.getByRole("checkbox").click();
    await expect(dialog.getByLabel("Fecha de pago")).not.toHaveValue(paidAt);
    await dialog.getByRole("checkbox").click();
    await expect(dialog.getByLabel("Fecha de pago")).toHaveValue(paidAt);
    await expect(dialog.getByLabel("Vencimiento")).toHaveValue(expiresAt);
  });

  test("a bono is listed apart and its button adds another one", async ({ page }) => {
    await find(page, "Socio 050");
    await expect(page.getByText("Bono", { exact: true }).filter({ visible: true })).toBeVisible();
    const request = sent(page, "POST");
    await page.getByRole("button", { name: "Nuevo bono para Socio 050" }).filter({ visible: true }).click();
    expect((await request).url()).toContain("/bulk-renew");
    expect((await request).postDataJSON()).toEqual({ ids: ["50"] });
  });

  test("payments page lists it without expiry", async ({ page }) => {
    await page.goto("/dashboard/pagos");
    await expect(page.getByText(/· bono$/).first()).toBeVisible();
  });
});
