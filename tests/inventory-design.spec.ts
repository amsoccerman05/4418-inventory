import {test, expect, type Locator} from '@playwright/test';
import {demo} from '../src/data';

// Only synthetic demo storage; the Playwright dev/preview server forces demo mode.
const key = 'frc-4418-inventory-v1';
const name = 'Kraken X60';
async function expectTarget(control: Locator) {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
}

test.beforeEach(async ({page}) => {
  await page.addInitScript(({key, data}) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data));
  }, {key, data: demo()});
});

for (const width of [320, 390, 1440]) {
  test(`inventory search, quantity and editor targets share the accessible scale at ${width}px`, async ({page}, testInfo) => {
    await page.setViewportSize({width, height: 900});
    await page.goto('/#inventory');
    const before = await page.evaluate(key => localStorage.getItem(key), key);
    const search = page.getByLabel('Search inventory', {exact: true});
    await search.fill(name);
    const clear = page.getByRole('button', {name: 'Clear search', exact: true});
    await expectTarget(clear);
    await search.focus();
    await page.keyboard.press('Tab');
    await expect(clear).toBeFocused();
    expect(await clear.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe('none');
    await page.keyboard.press('Enter');
    await expect(search).toHaveValue('');
    await search.fill(name);

    const disclosure = page.locator('.inventory-filters > summary');
    await expectTarget(disclosure);
    await disclosure.click();
    await expectTarget(page.getByLabel('Filter by area'));
    await expectTarget(page.getByRole('button', {name: 'Clear filters', exact: true}));
    await disclosure.click();

    const row = page.locator('.inventory-results tbody tr').filter({
      has: page.getByRole('button', {name, exact: true}),
    });
    await expect(row).toHaveCount(1);
    const details = row.getByRole('button', {name: `View details for ${name}`, exact: true});
    for (const control of [
      row.getByRole('button', {name, exact: true}),
      row.getByRole('button', {name: `Remove one ${name}`, exact: true}),
      row.getByRole('button', {name: `Add one ${name}`, exact: true}),
      row.locator('.location-link'),
      details,
    ]) await expectTarget(control);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({path: testInfo.outputPath(`design-results-${width}.png`), fullPage: true});

    await details.click();
    const modal = page.getByRole('dialog');
    await expect(modal.getByLabel('Item name *')).toHaveValue(name);
    for (const control of [
      modal.getByRole('button', {name: 'Close item details', exact: true}),
      modal.getByLabel('Item name *'),
      modal.getByLabel('Quantity *', {exact: true}),
      modal.locator('.more-details > summary'),
      modal.getByRole('button', {name: 'Cancel', exact: true}),
      modal.getByRole('button', {name: 'Save changes', exact: true}),
    ]) await expectTarget(control);
    expect(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (width <= 680) {
      expect(await search.evaluate(el => getComputedStyle(el).fontSize)).toBe('16px');
      expect(await modal.getByLabel('Item name *').evaluate(el => getComputedStyle(el).fontSize)).toBe('16px');
    }
    await page.screenshot({path: testInfo.outputPath(`design-editor-${width}.png`)});
    await modal.getByRole('button', {name: 'Cancel', exact: true}).click();
    await expect(modal).toHaveCount(0);
    await expect(search).toHaveValue(name);
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(before);
  });
}
