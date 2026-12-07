import { test, expect } from '@playwright/test';

test('operator console: telemetry, emergency, overrides, filters and responsive junction management', async ({ page }, testInfo) => {
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/'); await expect(page.getByRole('heading', { name: 'Bay Interlock Console' })).toBeVisible();
  await page.getByRole('button', { name: 'Vehicle arrives', exact: true }).click();
  await expect(page.getByText('Queued vehicles (1)')).toBeVisible();
  await page.getByRole('button', { name: 'Manual green NORTH', exact: true }).click();
  await expect(page.locator('.mode')).toHaveText('MANUAL');
  await page.getByRole('button', { name: 'Return to automatic' }).click();
  await expect(page.locator('.mode')).toHaveText('AUTOMATIC');
  await page.getByRole('button', { name: 'Emergency', exact: true }).click();
  await expect(page.locator('.mode')).toHaveText('EMERGENCY');
  await expect(page.getByRole('button', { name: 'Manual green EAST' })).toBeDisabled();
  await page.getByText('Queued vehicles (2)').click();
  await page.locator('.veh').filter({ hasText: 'EMERGENCY' }).getByRole('button', { name: 'clear' }).click();
  await expect(page.locator('.mode')).toHaveText('AUTOMATIC');
  await page.locator('.veh').getByRole('button', { name: 'clear' }).click();
  await expect(page.getByText('Queued vehicles (0)')).toBeVisible();
  const burst = [];
  const record = (request) => { if (request.method() === 'POST') burst.push(request.postDataJSON()); };
  page.on('request', record);
  await page.getByRole('button', { name: 'Concurrent stress test' }).click();
  await expect(page.locator('.log')).toContainText('duplicate');
  page.off('request', record);
  expect(burst).toHaveLength(5);
  expect(burst.some((body) => body.vehicle_type === 'TRUCK')).toBeTruthy();
  expect(burst.some((body) => body.vehicle_type === 'EMERGENCY')).toBeTruthy();
  expect(burst.some((body) => body.type === 'MANUAL_GREEN_REQUEST')).toBeTruthy();
  await expect(page.getByText('Queued vehicles (2)')).toBeVisible();
  await page.getByLabel('Filter type').selectOption('VEHICLE_ARRIVED');
  await expect(page.locator('tbody tr').first()).toContainText('VEHICLE_ARRIVED');
  await page.getByLabel('Filter direction').selectOption('NORTH');
  await page.getByLabel('Filter mode').selectOption('AUTOMATIC');
  await expect(page.locator('tbody tr').first()).toContainText('NORTH');
  await page.getByLabel('Junction ID', { exact: true }).fill('browser-b');
  await page.getByLabel('Junction name', { exact: true }).fill('Browser B');
  await page.getByRole('button', { name: 'Add junction' }).click();
  await expect(page.getByLabel('Junction', { exact: true })).toHaveValue('browser-b');
  await expect(page.getByText('Queued vehicles (0)')).toBeVisible();
  await page.getByLabel('Junction ID', { exact: true }).fill('browser-b');
  await page.getByRole('button', { name: 'Add junction' }).click();
  await expect(page.getByRole('alert')).toContainText('exists');
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await page.screenshot({ path: testInfo.outputPath('console-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath('console-mobile.png'), fullPage: true });
  expect(errors).toEqual([]);
  await page.route('**/api/**', (route) => route.abort());
  await expect(page.getByRole('alert')).toContainText('offline', { timeout: 5000 });
});

test('controller buttons: ACK, delayed ACK, NACK, TIMEOUT, OFFLINE and recovery', async ({ page, request }) => {
  await request.post('/api/junctions', { data: { id: 'faults', config: { minGreenMs: 1000 } } });
  await page.goto('/'); await page.getByLabel('Junction', { exact: true }).selectOption('faults');
  for (const name of ['ACK', 'ACK (delayed 2s)', 'NACK', 'TIMEOUT', 'OFFLINE']) {
    await expect(page.locator('.center')).toContainText('GREEN', { timeout: 15000 });
    await page.getByRole('button', { name, exact: true }).click();
    const state = await (await request.get('/api/junctions/faults')).json();
    await page.getByRole('button', { name: `Manual green ${state.phase.axis === 'NS' ? 'EAST' : 'NORTH'}`, exact: true }).click();
    if (name === 'NACK' || name === 'TIMEOUT' || name === 'OFFLINE') {
      await expect(page.locator('.mode')).toHaveText(name === 'OFFLINE' ? 'FAIL_SAFE' : 'DEGRADED', { timeout: 5000 });
      await page.getByRole('button', { name: 'Controller → auto-ACK' }).click();
      await expect(page.locator('.center')).toContainText('ALL_RED', { timeout: 15000 });
      await page.getByRole('button', { name: 'Return to automatic' }).click();
      await expect(page.locator('.mode')).toHaveText('AUTOMATIC');
    } else {
      await expect(page.locator('.center')).toContainText('GREEN', { timeout: 15000 });
      await page.getByRole('button', { name: 'Return to automatic' }).click();
    }
  }
});
