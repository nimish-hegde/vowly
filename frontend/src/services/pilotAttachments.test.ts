import assert from 'node:assert/strict';
import test from 'node:test';
import type { Quote, Vendor } from '../types/vowly.ts';
import {
  cleanupUnsavedPilotUpload,
  clearPendingPilotUpload,
  deletePilotAttachment,
  finalizePendingUploadAfterSave,
  getPilotAttachmentStatus,
  getPilotAttachmentUrl,
  listVendorAttachmentSources,
  loadPendingPilotUpload,
  PILOT_MAX_ATTACHMENT_BYTES,
  removeSavedQuoteAttachment,
  savePendingPilotUpload,
  uploadPilotAttachment,
  validatePilotUploadFile,
} from './pilotAttachments.ts';

test('pilot upload validation allows PDF, PNG, and JPEG within 10 MB and blocks unsupported types', () => {
  assert.equal(validatePilotUploadFile({ name: 'quote.pdf', type: 'application/pdf', size: 1024 }), null);
  assert.equal(validatePilotUploadFile({ name: 'quote.png', type: 'image/png', size: 1024 }), null);
  assert.equal(validatePilotUploadFile({ name: 'quote.jpg', type: 'image/jpeg', size: 1024 }), null);
  assert.match(
    validatePilotUploadFile({ name: 'quote.webp', type: 'image/webp', size: 1024 }) ?? '',
    /Unsupported format/,
  );
  assert.match(
    validatePilotUploadFile({ name: 'empty.pdf', type: 'application/pdf', size: 0 }) ?? '',
    /empty/,
  );
  assert.match(
    validatePilotUploadFile({ name: 'big.pdf', type: 'application/pdf', size: PILOT_MAX_ATTACHMENT_BYTES + 1 }) ?? '',
    /10 MB/,
  );
});

test('saved file controls list earlier versions and archived draft files without repeating shared files', () => {
  const quote = (id: string, attachmentId: string) => ({
    id, receivedDate: '2026-11-30',
    attachmentRef: { attachmentId, fileName: `${attachmentId}.pdf`, mimeType: 'application/pdf', sizeBytes: 10 },
  }) as Quote;
  const vendor = {
    archived: true,
    quotes: [quote('first', 'a'), quote('older', 'b'), quote('active', 'a')],
    draftQuote: quote('draft', 'c'),
  } as Vendor;
  assert.deepEqual(listVendorAttachmentSources(vendor, 'active').map(({ quoteId, label, ref }) => [quoteId, label, ref.attachmentId]), [
    ['active', 'Current quote', 'a'], ['draft', 'Draft', 'c'], ['older', 'Earlier quote', 'b'],
  ]);
});

test('pilot attachment status, upload, URL construction, and delete use workspace-scoped same-origin endpoints', async (t) => {
  const seen: Array<{ url: string; method?: string }> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    seen.push({ url, method: options.method });
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'same-origin');
    if (url.startsWith('/api/pilot/attachments/status')) {
      return Response.json({
        enabled: true,
        maxBytes: PILOT_MAX_ATTACHMENT_BYTES,
        maxPdfPages: 10,
        maxImageMegapixels: 20,
        allowedMimeTypes: ['application/pdf', 'image/png', 'image/jpeg'],
        privacyNotice: 'Stored privately.',
      });
    }
    if (url === '/api/pilot/attachments' && options.method === 'POST') {
      return Response.json({
        attachment: {
          attachmentId: '00000000-0000-4000-8000-000000000099',
          fileName: 'quote.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 5,
        },
      }, { status: 201 });
    }
    if (options.method === 'DELETE') {
      return Response.json({ deleted: true });
    }
    throw new Error('Unexpected fetch');
  });

  const status = await getPilotAttachmentStatus('ws-1', new AbortController().signal);
  assert.equal(status?.enabled, true);

  const file = new File([new Uint8Array([1, 2, 3, 4, 5])], 'quote.pdf', { type: 'application/pdf' });
  const ref = await uploadPilotAttachment('ws-1', file);
  assert.equal(ref.attachmentId, '00000000-0000-4000-8000-000000000099');
  assert.equal(
    getPilotAttachmentUrl('ws-1', ref.attachmentId),
    '/api/pilot/attachments/00000000-0000-4000-8000-000000000099?workspaceId=ws-1',
  );
  assert.equal(await deletePilotAttachment('ws-1', ref.attachmentId), true);
  assert.equal(seen.length, 3);
});

test('deletePilotAttachment returns false on network errors so callers keep a retry handle', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Network unavailable');
  });
  assert.equal(await deletePilotAttachment('ws-1', '00000000-0000-4000-8000-000000000099'), false);
});

test('removeSavedQuoteAttachment preserves retry handle on storage delete failure and retries unlink idempotently', async () => {
  let unlinkCalls = 0;
  const failedDelete = await removeSavedQuoteAttachment({
    workspaceId: 'ws-1',
    vendorId: 'ven-1',
    quoteId: 'q-1',
    attachmentId: '00000000-0000-4000-8000-000000000099',
    isPilot: true,
    deleteAttachment: async () => false,
    unlinkQuote: async () => {
      unlinkCalls++;
      return true;
    },
  });
  assert.equal(failedDelete.ok, false);
  if (!failedDelete.ok) assert.equal(failedDelete.stage, 'delete');
  assert.equal(unlinkCalls, 0);

  let deleteCalls = 0;
  const failedUnlink = await removeSavedQuoteAttachment({
    workspaceId: 'ws-1',
    vendorId: 'ven-1',
    quoteId: 'q-1',
    attachmentId: '00000000-0000-4000-8000-000000000099',
    isPilot: true,
    deleteAttachment: async () => {
      deleteCalls++;
      return true;
    },
    unlinkQuote: async () => {
      unlinkCalls++;
      return false;
    },
  });
  assert.equal(failedUnlink.ok, false);
  if (!failedUnlink.ok) assert.equal(failedUnlink.stage, 'unlink');
  assert.equal(deleteCalls, 1);
  assert.equal(unlinkCalls, 1);

  const retrySuccess = await removeSavedQuoteAttachment({
    workspaceId: 'ws-1',
    vendorId: 'ven-1',
    quoteId: 'q-1',
    attachmentId: '00000000-0000-4000-8000-000000000099',
    isPilot: true,
    deleteAttachment: async () => {
      deleteCalls++;
      return true; // 404 already removed in Storage
    },
    unlinkQuote: async () => {
      unlinkCalls++;
      return true;
    },
  });
  assert.deepEqual(retrySuccess, { ok: true });
  assert.equal(deleteCalls, 2);
  assert.equal(unlinkCalls, 2);
});

test('unsaved pilot uploads clean up on dismissal and retain a recoverable pending handle when delete fails', async (t) => {
  const storage = new Map<string, string>();
  const mockSessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  };
  const originalSessionStorage = globalThis.sessionStorage;
  Object.defineProperty(globalThis, 'sessionStorage', { value: mockSessionStorage, configurable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'sessionStorage', { value: originalSessionStorage, configurable: true });
  });

  const pending = {
    attachmentId: '00000000-0000-4000-8000-000000000055',
    fileName: 'unsaved.pdf',
    mimeType: 'application/pdf' as const,
    sizeBytes: 1024,
  };
  savePendingPilotUpload('ws-1', pending);
  assert.deepEqual(loadPendingPilotUpload('ws-1'), pending);

  // Failed dismissal delete retains pending handle for recovery
  const failed = await cleanupUnsavedPilotUpload({
    workspaceId: 'ws-1',
    attachment: pending,
    deleteAttachment: async () => false,
  });
  assert.equal(failed.cleaned, false);
  assert.deepEqual(loadPendingPilotUpload('ws-1'), pending);

  // Successful dismissal delete clears pending handle
  const succeeded = await cleanupUnsavedPilotUpload({
    workspaceId: 'ws-1',
    attachment: pending,
    deleteAttachment: async () => true,
  });
  assert.deepEqual(succeeded, { cleaned: true });
  assert.equal(loadPendingPilotUpload('ws-1'), null);

  // Saving a quote clears pending handle without deleting the saved attachment
  savePendingPilotUpload('ws-1', pending);
  clearPendingPilotUpload('ws-1');
  assert.equal(loadPendingPilotUpload('ws-1'), null);
});

test('every save outcome asks the server to clean up an upload only if it is unlinked', async (t) => {
  const storage = new Map<string, string>();
  const mockSessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  };
  const originalSessionStorage = globalThis.sessionStorage;
  Object.defineProperty(globalThis, 'sessionStorage', { value: mockSessionStorage, configurable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'sessionStorage', { value: originalSessionStorage, configurable: true });
  });

  const pending = {
    attachmentId: '00000000-0000-4000-8000-000000000077',
    fileName: 'menu.pdf',
    mimeType: 'application/pdf' as const,
    sizeBytes: 2048,
  };

  for (const [label, settled] of [
    ['saved draft or approved source stays linked', true],
    ['duplicate revision or switched to text leaves an unlinked upload', true],
    ['failed removal stays recoverable on reload', false],
  ] as const) {
    savePendingPilotUpload('ws-1', pending);
    const checked: unknown[] = [];
    const result = await finalizePendingUploadAfterSave({
      workspaceId: 'ws-1',
      pendingAttachment: pending,
      deleteAttachment: async (...args) => { checked.push(args); return settled; },
    });
    assert.deepEqual(checked, [['ws-1', pending.attachmentId, true]], label);
    assert.equal(result.cleared, settled, label);
    assert.deepEqual(loadPendingPilotUpload('ws-1'), settled ? null : pending, label);
  }
});
