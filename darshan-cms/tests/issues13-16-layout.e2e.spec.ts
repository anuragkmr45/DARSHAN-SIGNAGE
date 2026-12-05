import { expect, test, type Page } from "@playwright/test";
import { ADMIN_TEST_USER_ID, ADMIN_TEST_ROLE_ID, adminAuthorization } from "./helpers/selfAuthorization";

async function installLayoutPicker(page: Page) {
  const actor = { id: ADMIN_TEST_USER_ID, email: "layout-picker@example.invalid", role: "ADMIN", role_id: ADMIN_TEST_ROLE_ID };
  const ratios = [["9:16", "Portrait"], ["16:9", "Widescreen"], ["1:1", "Square"], ["4:3", "Standard"], ["21:9", "Ultrawide"], ["3:2", "Photo"], ["16:10", "Wide"], ["2:3", "Tall"], ["5:4", "Classic"]];
  await page.route("**/config/app-config.json", route => route.fulfill({ json: { cms: { environment: { name: "development", deploymentId: "layout-picker", cmsId: "qa" }, api: { baseUrl: new URL(route.request().url()).origin }, realtime: { socketBaseUrl: new URL(route.request().url()).origin, socketTransports: ["websocket"] } } } }));
  await page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ json: body });
    if (path === "/api/v1/auth/me") return json(actor);
    if (path === "/api/v1/auth/authorization") return json(adminAuthorization(actor));
    if (path === "/api/v1/notifications/unread-count") return json({ unread_total: 0 });
    if (path === "/api/v1/screens/aspect-ratios") return json({ items: ratios.map(([aspect_ratio, name]) => ({ aspect_ratio, name })), defaults: [] });
    if (path === "/api/v1/layouts") return json({ items: [], pagination: { page: 1, limit: 100, total: 0 } });
    return json({ items: [] });
  });
}

test("schedule layout ratio popup keeps All and selected Portrait within short viewports", async ({ page }, info) => {
  await installLayoutPicker(page);
  for (const viewport of [{ width: 1366, height: 600 }, { width: 390, height: 620 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/schedule/new");
    const trigger = page.getByRole("combobox", { name: "Layout aspect ratio", exact: true });
    await trigger.click();
    await page.getByRole("option", { name: /9:16.*Portrait/ }).click();
    await trigger.click();
    const popup = page.getByRole("listbox");
    await expect(popup).toBeVisible();
    const bounds = await popup.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(8);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 8);
    await expect(page.getByRole("option", { name: "All aspect ratios", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("option", { name: /9:16.*Portrait/ })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath(`layout-ratio-${viewport.width}.png`) });
    await page.getByRole("option", { name: "All aspect ratios", exact: true }).click();
    await expect(trigger).toContainText("All aspect ratios");
  }
});
