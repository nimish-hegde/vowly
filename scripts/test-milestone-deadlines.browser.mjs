// Build the frontend, then run with Node 22+ and Playwright installed.
// PLAYWRIGHT_MODULE can point to the file URL of an existing Playwright installation.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDemoWorkspace } from '../frontend/src/data/demoWorkspace.ts';
import { applyPilotWorkspaceAction } from '../src/pilot-workspace-actions.ts';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const quoteSource = 'Synthetic Hall: flat CAD $1,000. The balance date in the source is 03/04/2027.';

async function verifyDeadline({ kind, expectedDate, expectedText, packageSchedule = false, shared = false }) {
  const workspace = createDemoWorkspace();
  Object.assign(workspace, { vendors: [], tasks: [], activities: [], payments: [], manualExpenses: [] });
  workspace.events = [
    { ...workspace.events[0], id: 'event-one', name: 'Reception', date: '2027-09-11' },
    { ...workspace.events[0], id: 'event-two', name: 'Ceremony', date: '2027-10-01' },
  ];
  let record = { version: 1, workspace };
  let saveFailure;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  try {
    const milestone = { label: 'Balance', amount: 1000, dueDate: '03/04/2027', sourceExcerpt: '03/04/2027' };
    const extraction = {
      vendorName: 'Synthetic Hall', category: 'venue', events: ['Reception'], quoteKind: 'personalized',
      currency: 'CAD', taxStatus: 'included', gratuityStatus: 'included', openQuestions: [],
      lineItems: [{ label: 'Hall', amount: 1000, pricingType: 'flat', sourceExcerpt: 'flat CAD $1,000' }],
      paymentTerms: { methodRule: 'unknown', milestones: packageSchedule ? [
        { ...milestone, label: 'Inactive quote-level balance' },
      ] : [milestone] },
      ...(packageSchedule ? {
        lineItems: [],
        packages: [{
          id: 'included-package', name: 'Hall package', pricingType: 'flat', amount: 1000,
          sourceExcerpt: 'flat CAD $1,000', paymentTerms: { methodRule: 'unknown', milestones: [milestone] },
        }],
      } : {}),
    };
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1') return route.abort();
      const { pathname } = url;
      if (pathname === '/api/pilot/workspace') {
        return route.fulfill({ json: { account: { id: 'tester', displayName: 'Synthetic tester' }, record } });
      }
      if (pathname === '/api/pilot/workspace/actions') {
        const request = route.request().postDataJSON();
        try {
          assert.equal(request.version, record.version);
          record = { version: record.version + 1, workspace: applyPilotWorkspaceAction(record.workspace, request.action) };
          return route.fulfill({ json: { record } });
        } catch (error) {
          saveFailure = error;
          return route.fulfill({ status: 422, json: { error: error.message } });
        }
      }
      if (pathname === '/api/pilot/extraction') {
        return route.fulfill({ json: route.request().method() === 'GET'
          ? { enabled: true, disclosure: 'Synthetic test only.' } : { quote: extraction } });
      }
      if (pathname.startsWith('/api/pilot/')) return route.fulfill({ json: { enabled: false } });
      const asset = pathname === '/workspace' ? 'index.html' : pathname.slice(1);
      if (!/^(index\.html|assets\/[a-zA-Z0-9_.-]+)$/.test(asset)) return route.abort();
      return route.fulfill({
        body: await readFile(new URL('../frontend/dist/' + asset, import.meta.url)),
        contentType: asset.endsWith('.html') ? 'text/html' : asset.endsWith('.js') ? 'application/javascript' : 'text/css',
      });
    });

    await page.goto('http://127.0.0.1:4181/workspace');
    await button(page, 'Import quote').click();
    await page.getByPlaceholder(/Paste an email/).fill(quoteSource);
    await page.getByRole('checkbox', { name: /I agree to send/ }).check();
    await button(page, 'Analyze quote with AI').click();
    const relative = page.getByLabel('Balance milestone relative deadline', { exact: true });
    const exact = page.getByLabel('Balance milestone due date', { exact: true });
    const approve = button(page, 'Approve Quote');
    await relative.waitFor();
    assert.equal(await approve.isDisabled(), true);
    const initialRelative = await relative.elementHandle();
    const initialExact = await exact.elementHandle();
    if (shared) {
      await button(page, 'Vendor details & event assignment').click();
      await button(page, 'Ceremony').click();
    }
    if (kind === 'relative' || kind === 'tbd') {
      const correction = kind === 'relative' ? '60 days before event' : 'TBD';
      await relative.focus();
      for (let index = 0; index < correction.length; index++) {
        await page.keyboard.type(correction[index]);
        assert.equal(await initialRelative.evaluate((input) => input === document.activeElement), true);
        assert.equal(await relative.inputValue(), correction.slice(0, index + 1));
        assert.equal(await approve.isDisabled(), true);
      }
      await button(page, 'Apply deadline').click();
      assert.equal(await relative.inputValue(), correction);
    } else {
      await exact.focus();
      await exact.fill('2027-04-07');
      assert.equal(await initialExact.evaluate((input) => input === document.activeElement), true);
      assert.equal(await approve.isDisabled(), true);
      await button(page, 'Apply deadline').click();
      assert.equal(await exact.inputValue(), '2027-04-07');
      if (kind === 'clear') {
        await exact.fill('');
        assert.equal(await initialExact.evaluate((input) => input === document.activeElement), true);
        assert.equal(await approve.isDisabled(), true);
        assert.equal(await button(page, 'Apply deadline').isDisabled(), true);
        await button(page, 'Clear date').click();
        assert.equal(await exact.inputValue(), '');
        assert.equal(await relative.inputValue(), '');
      }
    }
    assert.equal(await initialRelative.evaluate((input) => input.isConnected), true);
    assert.equal(await initialExact.evaluate((input) => input.isConnected), true);
    if (shared) {
      await page.getByText(/Choose the linked event when booking/).waitFor();
      assert.equal(await page.getByText(/Due 2027-07-13/).count(), 0);
    }
    if (kind === 'tbd') {
      await button(page, 'Save as Draft').click();
      await approve.waitFor({ state: 'hidden' });
      assert.equal(record.workspace.vendors[0].draftQuote.paymentMilestones[0].relativeDeadlineText, 'TBD');
      assert.equal(record.workspace.payments.length, 0);
      await page.reload();
      await button(page, 'Vendors').click();
      await button(page, 'Synthetic Hall').first().click();
      await button(page, 'Resolve draft').click();
      assert.equal(await relative.inputValue(), 'TBD');
    }

    await approve.click();
    await approve.waitFor({ state: 'hidden' });
    if (saveFailure) throw saveFailure;
    const vendor = record.workspace.vendors[0];
    const approved = vendor.quotes[0];
    const saved = (packageSchedule ? approved.packages[0] : approved).paymentMilestones[0];
    assert.equal(saved.dueDate, kind === 'exact' ? '2027-04-07' : undefined);
    assert.equal(saved.relativeDeadlineText, kind === 'relative' ? '60 days before event' : kind === 'clear' ? '' : expectedText);
    assert.equal(saved.relativeDaysBeforeEvent, kind === 'relative' ? 60 : undefined);
    assert.equal(saved.sourceExcerpt, milestone.sourceExcerpt);
    assert.equal(saved.amount, 1000);
    assert.equal(record.workspace.payments.length, 0);

    await page.reload();
    await button(page, 'Vendors').click();
    await button(page, 'Synthetic Hall').first().click();
    await button(page, 'Confirm booking').click();
    const dialog = page.getByRole('dialog', { name: 'Confirm vendor booking' });
    if (shared) {
      assert.equal(await dialog.locator('button[type=submit]').isDisabled(), true);
      await dialog.getByLabel('Event date anchor').selectOption('event-two');
    }
    await button(dialog, 'Confirm Booking & Activate Schedule').click();
    await dialog.waitFor({ state: 'hidden' });
    if (saveFailure) throw saveFailure;
    const [payment] = record.workspace.payments;
    assert.equal(payment.dueDate, expectedDate);
    assert.equal(payment.status, expectedDate ? 'Upcoming' : 'Date TBD');
    if (expectedText) assert.equal(payment.relativeDueLabel, expectedText);
    assert.equal(payment.amount, 1000);
    assert.equal(record.workspace.payments.length, 1);
    console.log('Passed ' + kind + (shared ? ' with explicit multi-event anchor' : '') + (packageSchedule ? ' on a single package' : ''));
  } finally {
    await page.close();
  }
}

try {
  await verifyDeadline({ kind: 'relative', expectedDate: '2027-08-02', shared: true });
  await verifyDeadline({ kind: 'tbd', expectedDate: null, expectedText: 'TBD' });
  await verifyDeadline({ kind: 'exact', expectedDate: '2027-04-07', packageSchedule: true });
  await verifyDeadline({ kind: 'clear', expectedDate: null });
} finally {
  await browser.close();
}
