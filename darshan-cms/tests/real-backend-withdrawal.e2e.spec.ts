import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('real backend: one SPA retains withdrawal evidence and idempotent repair', async ({ page, request }) => {
  test.setTimeout(90_000);
  test.skip(!process.env.CMS_REAL_FIXTURE, 'Run scripts/run-real-backend-withdrawal.mjs for an owned migrated database');
  const fixture = JSON.parse(readFileSync(process.env.CMS_REAL_FIXTURE!, 'utf8'));
  const origin = process.env.E2E_BASE_URL!;
  const api = process.env.CMS_REAL_API!;
  await page.context().addCookies([
    { name: 'access_token', value: fixture.token, url: origin, httpOnly: true, sameSite: 'Lax' },
    { name: 'csrf_token', value: 'owned-real-backend-csrf', url: origin, sameSite: 'Lax' },
  ]);
  const writes: Array<{ url: string; key?: string }> = [];
  page.on('request', req => { if (req.method() === 'POST' && /take-down|reconcile/.test(req.url())) writes.push({ url: req.url(), key: req.headers()['idempotency-key'] }); });
  await page.goto('/schedule');
  await page.evaluate(() => { (window as any).__singleSpaMarker = crypto.randomUUID(); });
  const marker = await page.evaluate(() => (window as any).__singleSpaMarker);
  await page.getByRole('tab', { name: 'Published 1', exact: true }).click();
  await page.getByRole('button', { name: `Open ${fixture.name} request details` }).click();
  await page.getByRole('button', { name: 'Take Down Schedule' }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByLabel('Notifications (F8)').getByText('Withdrawal saved', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Taken Down 2', exact: true }).click();
  await page.getByRole('button', { name: `Open ${fixture.name} request details` }).click();
  const progress = page.getByRole('region', { name: 'Withdrawal delivery progress' });
  await expect(progress.getByText('Real backend pending player: Player confirmation pending')).toBeVisible();
  await expect(progress.getByText(/renderer reports: 0/)).toBeVisible();
  await progress.getByRole('button', { name: 'Reconcile delivery', exact: true }).click();
  await expect(progress.getByText(/Delivery repair accepted/)).toBeVisible();
  await expect(progress.getByText(/delivery generation 1/)).toBeVisible();
  const repairWrite = writes.find(write => write.url.endsWith('/reconcile'))!;
  expect(repairWrite.key).toBeTruthy();
  // Replay the exact committed repair identity against the real HTTP API.
  const repeated = await request.post(repairWrite.url, { headers: { authorization: `Bearer ${fixture.token}`, 'idempotency-key': repairWrite.key! }, data: {} });
  expect(repeated.status()).toBe(200);
  expect(await repeated.json()).toMatchObject({ delivery_generation: 1, repeated: true });
  await page.getByRole('button', { name: 'Close request details' }).click();
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
  await page.getByRole('link', { name: /Schedule Queue|Schedule/, exact: false }).first().click();
  await page.getByRole('tab', { name: 'Taken Down 2', exact: true }).click();
  await page.getByRole('button', { name: `Open ${fixture.name} request details` }).click();
  await expect(progress.getByText(/delivery generation 1/)).toBeVisible();
  await expect(progress.getByText(/renderer reports: 0/)).toBeVisible();
  expect(await page.evaluate(() => (window as any).__singleSpaMarker)).toBe(marker);
  expect(writes.filter(write => write.url.endsWith('/take-down'))).toHaveLength(1);
  const detail = await request.get(`${api}/api/v1/schedule-requests/${fixture.requestId}/playback-transitions`, { headers: { authorization: `Bearer ${fixture.token}` } });
  expect(detail.status()).toBe(200);
  expect((await detail.json()).items).toHaveLength(1);
  await page.getByRole('button', { name: 'Close request details' }).click();
  await page.getByRole('button', { name: `Open ${fixture.legacyName} request details` }).click();
  await expect(progress.getByText('Operation evidence is unavailable for this legacy withdrawal. Player confirmation is unknown.')).toBeVisible();
  await expect(progress.getByRole('button', { name: 'Reconcile delivery' })).toHaveCount(0);
});
