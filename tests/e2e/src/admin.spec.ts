import { expect, test, type Page } from '@playwright/test';
import { e2eEnv } from './support.ts';

async function openAdmin(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').fill('demo.admin@example.com');
  await page.getByLabel('Password').fill(e2eEnv('SEED_DEMO_PASSWORD'));
  await page.locator('form.auth-form').getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Admin', exact: true }).click();
}

test('admin: coverage and feed versions; unknown source refused', async ({ page }) => {
  await openAdmin(page);
  const coverage = page.locator('table.coverage');
  await expect(coverage.getByRole('row', { name: /Warsaw/ })).toContainText('%');
  await expect(page.locator('.version').filter({ hasText: 'Warsaw' }).first()).toContainText('active');

  await page.getByLabel('Feed source').fill('nope');
  await page.getByRole('button', { name: 'Download and import' }).click();
  await expect(page.locator('.import [role=alert]')).toContainText('Unknown feed source');
});

test('admin adds a city found by name; users see it without a timetable', async ({ page }) => {
  // A new code each run (the database outlives the test); a tiny area so the grid is small.
  const code = `q${String.fromCharCode(97 + Math.floor(Math.random() * 26))}${String.fromCharCode(97 + Math.floor(Math.random() * 26))}`;
  const name = `Testburg ${code}`;
  const area = {
    type: 'Polygon',
    coordinates: [
      [
        [24.0, 55.0],
        [24.02, 55.0],
        [24.02, 55.01],
        [24.0, 55.01],
        [24.0, 55.0],
      ],
    ],
  };
  // Only OpenStreetMap is answered by the test; adding the city goes through the real services.
  await page.route('**/api/v1/admin/boundaries?**', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            osmId: 'relation/1',
            name,
            displayName: `${name}, Test County, Lithuania`,
            countryCode: 'LT',
            center: { lat: 55.005, lon: 24.01 },
            bounds: { west: 24.0, south: 55.0, east: 24.02, north: 55.01 },
            boundary: area,
          },
        ],
      },
    }),
  );
  await openAdmin(page);
  await page.getByRole('textbox', { name: /City name/ }).fill(name);
  await page.getByRole('button', { name: 'Find' }).click();
  await page.getByRole('button', { name }).click();
  await expect(page.getByRole('img', { name: `Boundary of ${name}, Test County, Lithuania` })).toBeVisible();
  await page.getByRole('textbox', { name: /Code/ }).fill(code);
  await page.getByRole('combobox', { name: 'Time zone' }).selectOption('Europe/Vilnius');
  await page.getByRole('button', { name: 'Add the city' }).click();
  await expect(page.getByRole('status').filter({ hasText: `${name} added` })).toBeVisible();
  await expect(page.getByRole('rowheader', { name: `${name} (${code})` })).toBeVisible();

  await page.goto(`/cities/${code}`);
  await expect(page.getByText(`There is no timetable for ${name} yet.`)).toBeVisible();
});
