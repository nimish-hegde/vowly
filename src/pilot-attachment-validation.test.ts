import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import {
  AttachmentValidationError,
  createFailClosedAttachmentScanner,
  PILOT_ATTACHMENT_MAX_BYTES,
  validatePilotAttachment,
  type AttachmentScanner,
} from './pilot-attachment-validation.ts';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const VALID_JPG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

const cleanScanner: AttachmentScanner = {
  async scan() {
    return { clean: true };
  },
};

async function createPdf(pageCount: number, configure?: (doc: PDFDocument) => void): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([200, 200]);
  }
  configure?.(doc);
  return Buffer.from(await doc.save());
}

test('fail-closed attachment scanner stays disabled unless verified and wired', () => {
  assert.equal(createFailClosedAttachmentScanner({}), null);
  assert.equal(createFailClosedAttachmentScanner({ VOWLY_ATTACHMENT_SCANNER_VERIFIED: 'true' }), null);
  assert.equal(createFailClosedAttachmentScanner({ VOWLY_ATTACHMENT_SCANNER_VERIFIED: 'false' }, cleanScanner), null);
  assert.equal(
    createFailClosedAttachmentScanner({ VOWLY_ATTACHMENT_SCANNER_VERIFIED: 'true' }, cleanScanner),
    cleanScanner,
  );
});

test('accepts valid PNG, JPEG, and 10-page PDF (including harmless URI link) with sanitized names', async () => {
  const png = await validatePilotAttachment(VALID_PNG, '../../receipt\\quote?.png', cleanScanner);
  assert.equal(png.mimeType, 'image/png');
  assert.equal(png.fileName, 'quote_.png');
  assert.equal(png.pageCount, null);
  assert.equal(png.sha256.length, 64);

  const truncatedName = await validatePilotAttachment(VALID_PNG, `${'a'.repeat(199)}💍.png`, cleanScanner);
  assert.equal(truncatedName.fileName.length, 200);
  assert.ok(truncatedName.fileName.isWellFormed());

  const jpg = await validatePilotAttachment(VALID_JPG, 'vendor-photo.jpeg', cleanScanner);
  assert.equal(jpg.mimeType, 'image/jpeg');
  assert.equal(jpg.fileName, 'vendor-photo.jpeg');
  assert.equal(jpg.pageCount, null);

  const pdfBytes = await createPdf(10, (doc) => {
    const page = doc.getPage(0);
    const link = doc.context.obj({
      Type: PDFName.of('Annot'),
      Subtype: PDFName.of('Link'),
      Rect: [0, 0, 50, 20],
      A: {
        S: PDFName.of('URI'),
        URI: PDFString.of('https://vendor.example.test/menu'),
      },
    });
    page.node.set(PDFName.of('Annots'), doc.context.obj([link]));
  });
  const pdf = await validatePilotAttachment(pdfBytes, 'brochure.pdf', cleanScanner);
  assert.equal(pdf.mimeType, 'application/pdf');
  assert.equal(pdf.pageCount, 10);
});

test('rejects empty, oversized, spoofed, and oversized-pixel attachments', async () => {
  await assert.rejects(
    () => validatePilotAttachment(Buffer.alloc(0), 'empty.pdf', cleanScanner),
    AttachmentValidationError,
  );
  await assert.rejects(
    () => validatePilotAttachment(Buffer.alloc(PILOT_ATTACHMENT_MAX_BYTES + 1), 'huge.pdf', cleanScanner),
    /10 MB/,
  );
  await assert.rejects(
    () => validatePilotAttachment(Buffer.from('<html>not a pdf</html>'), 'fake.pdf', cleanScanner),
    /Unsupported file format/,
  );
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  await assert.rejects(
    () => validatePilotAttachment(gif, 'animated.png', cleanScanner),
    /Unsupported file format/,
  );

  const hugePixelsPng = Buffer.from(VALID_PNG);
  hugePixelsPng.writeUInt32BE(5001, 16);
  hugePixelsPng.writeUInt32BE(4001, 20);
  await assert.rejects(
    () => validatePilotAttachment(hugePixelsPng, 'huge-dimensions.png', cleanScanner),
    /20 megapixels/,
  );
});

test('rejects >10-page, malformed, encrypted, and active-content PDFs', async () => {
  const tooLong = await createPdf(11);
  await assert.rejects(
    () => validatePilotAttachment(tooLong, '11-pages.pdf', cleanScanner),
    /10 pages or fewer/,
  );

  const malformed = Buffer.from('%PDF-1.4\n1 0 obj\n<< /broken >>\nendobj\n%%EOF');
  await assert.rejects(
    () => validatePilotAttachment(malformed, 'malformed.pdf', cleanScanner),
    /could not be read/,
  );

  const encryptedLike = await createPdf(1, (doc) => {
    doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: PDFName.of('Standard') });
  });
  await assert.rejects(
    () => validatePilotAttachment(encryptedLike, 'encrypted.pdf', cleanScanner),
    AttachmentValidationError,
  );

  const jsPdf = await createPdf(1, (doc) => {
    doc.catalog.set(
      PDFName.of('OpenAction'),
      doc.context.obj({ S: PDFName.of('JavaScript'), JS: PDFString.of('app.alert(1)') }),
    );
  });
  await assert.rejects(
    () => validatePilotAttachment(jsPdf, 'js.pdf', cleanScanner),
    /scripts, embedded files, or active actions/,
  );

  const embeddedPdf = await createPdf(1, (doc) => {
    doc.catalog.set(
      PDFName.of('Names'),
      doc.context.obj({ EmbeddedFiles: { Names: [] } }),
    );
  });
  await assert.rejects(
    () => validatePilotAttachment(embeddedPdf, 'embedded.pdf', cleanScanner),
    /scripts, embedded files, or active actions/,
  );

  const xfaPdf = await createPdf(1, (doc) => {
    doc.catalog.set(
      PDFName.of('AcroForm'),
      doc.context.obj({ XFA: [] }),
    );
  });
  await assert.rejects(
    () => validatePilotAttachment(xfaPdf, 'xfa.pdf', cleanScanner),
    /scripts, embedded files, or active actions/,
  );
});

test('fails closed when malware scanner rejects or throws', async () => {
  await assert.rejects(
    () => validatePilotAttachment(VALID_PNG, 'infected.png', {
      async scan() { return { clean: false, reason: 'Blocked by synthetic malware rule.' }; },
    }),
    /Blocked by synthetic malware rule/,
  );
  await assert.rejects(
    () => validatePilotAttachment(VALID_PNG, 'scanner-down.png', {
      async scan() { throw new Error('Scanner connection timed out'); },
    }),
    /could not be security-checked/,
  );
});
