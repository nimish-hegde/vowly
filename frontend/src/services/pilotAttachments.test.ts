import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deletePilotAttachment,
  getPilotAttachmentStatus,
  getPilotAttachmentUrl,
  PILOT_MAX_ATTACHMENT_BYTES,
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
