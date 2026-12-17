import { test, expect } from "@playwright/test";
import { setupApiMocks } from "./fixtures/setup-mocks";

// Tablet widths, where the sidebar is shown beside wide content such as the members table.
const WIDTHS = [768, 820, 900];
const PAGES = ["/dashboard", "/dashboard/socios", "/dashboard/pagos", "/dashboard/depuracion"];

test.describe("Layout · no horizontal page overflow", () => {
  for (const path of PAGES) {
    test(`${path} fits the viewport next to the sidebar`, async ({ page }) => {
      await setupApiMocks(page);
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
      }
    });
  }
});
