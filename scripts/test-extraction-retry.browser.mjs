// Build the frontend, then run with Node 22+ and Playwright installed.
// PLAYWRIGHT_MODULE can point to the file URL of an existing Playwright installation.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDemoWorkspace } from '../frontend/src/data/demoWorkspace.ts';
import { applyPilotWorkspaceAction } from '../src/pilot-workspace-actions.ts';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const quoteSource = 'Synthetic Hall: flat CAD $1,000.';
const attachment = { attachmentId: 'e61ca9d4-21e8-4aae-aafe-181aa8e78694', fileName: 'synthetic.pdf', mimeType: 'application/pdf', sizeBytes: 32 };

async function verifyRetry(kind) {
  const withAttachment = kind === 502;
  const requests = [];
  let uploads = 0;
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
    const extraction = {
      vendorName: 'Synthetic Hall', category: 'venue', events: ['Reception'], quoteKind: 'personalized',
      currency: 'CAD', taxStatus: 'included', gratuityStatus: 'included', openQuestions: [],
      lineItems: [{ label: 'Hall', amount: 1000, pricingType: 'flat', sourceExcerpt: 'flat CAD $1,000' }],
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
      if (pathname === '/api/pilot/attachments/status') {
        return route.fulfill({ json: { enabled: true, allowedMimeTypes: ['application/pdf'],
          maxBytes: 10485760, maxPdfPages: 10, maxImageMegapixels: 20, privacyNotice: 'Synthetic', unlinkedAttachments: [] } });
      }
      if (pathname.startsWith('/api/pilot/attachments/') && route.request().method() === 'DELETE') {
        assert.equal(url.searchParams.get('unlinkedOnly'), 'true');
        assert.ok(record.workspace.vendors[0].quotes[0].attachmentRef);
        return route.fulfill({ status: 409, json: { error: 'Attachment is linked' } });
      }
      if (pathname === '/api/pilot/attachments') {
        assert.equal(route.request().method(), 'POST', 'Closing after a failure must preserve the upload');
        uploads++;
        return route.fulfill({ json: { attachment } });
      }
      if (pathname === '/api/pilot/extraction') {
        if (route.request().method() === 'GET') {
          return route.fulfill({ json: { enabled: true, supportsAttachments: true, disclosure: 'Synthetic test only.' } });
        }
        const body = route.request().postDataJSON();
        requests.push(body);
        if (requests.length === 1) {
          if (kind === 'timeout') return route.abort('timedout');
          return route.fulfill({ status: kind, json: kind === 502 ? { failedRequestId: body.requestId } : {} });
        }
        assert.notEqual(kind, 429, 'Rate limits must not trigger another request');
        return route.fulfill({ json: { quote: extraction } });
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
    if (withAttachment) {
      await button(page, 'Upload PDF').click();
      await page.locator('input[type=file]').setInputFiles({ name: attachment.fileName, mimeType: attachment.mimeType,
        buffer: Buffer.from('%PDF-1.7 synthetic') });
      await page.getByText(attachment.fileName, { exact: true }).waitFor();
    }
    const text = page.getByPlaceholder(/Paste an email/);
    const consent = page.getByRole('checkbox', { name: /I agree to send/ });
    await text.fill(quoteSource);
    await consent.check();
    await button(page, 'Analyze quote with AI').evaluate((control) => { control.click(); control.click(); });
    await page.getByText('Extraction did not complete', { exact: true }).waitFor();
    assert.equal(requests.length, 1);
    assert.equal(await text.inputValue(), quoteSource);
    if (kind === 429) {
      await page.getByText(/extraction limit was reached/).waitFor();
      await button(page, 'Continue with manual entry').click();
      await page.getByRole('heading', { name: 'Review Quote', exact: true }).waitFor();
      assert.equal(requests.length, 1);
      console.log('Passed rate-limit and manual recovery');
      return;
    }
    if (withAttachment) {
      await button(page, 'Close modal').click();
      await button(page, 'Import quote').click();
      await page.getByText(attachment.fileName, { exact: true }).waitFor();
      assert.equal(await text.inputValue(), quoteSource);
      assert.equal(await consent.isChecked(), false);
      await consent.check();
    }
    await button(page, kind === 502 ? 'Retry extraction' : 'Check extraction request').click();
    const approve = button(page, 'Approve Quote');
    await approve.waitFor();
    assert.equal(requests.length, 2);
    const [initial, retry] = requests;
    assert.equal(initial.text, retry.text);
    assert.equal(initial.attachmentId, retry.attachmentId);
    if (kind === 502) assert.notEqual(initial.requestId, retry.requestId);
    else assert.equal(initial.requestId, retry.requestId);
    assert.equal(uploads, withAttachment ? 1 : 0);
    await approve.click();
    await approve.waitFor({ state: 'hidden' });
    if (saveFailure) throw saveFailure;
    assert.equal(record.workspace.vendors[0].quotes[0].sourceText, quoteSource);
    assert.equal(record.workspace.vendors[0].quotes[0].attachmentRef?.attachmentId, withAttachment ? attachment.attachmentId : undefined);
    assert.equal(record.workspace.payments.length, 0);
    console.log('Passed ' + kind + ' retry and approval');
  } finally {
    await page.close();
  }
}

try {
  for (const kind of [502, 'timeout', 429]) await verifyRetry(kind);
} finally {
  await browser.close();
}
