import { createServer } from 'node:net';
import { createClamdScanner, pingClamd, waitForClamdReady } from './pilot-clamd-scanner.ts';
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

test('clamd scans the exact validated document with a bounded, fail-closed response', async (t) => {
  const pdf = await createPdf(1);
  for (const [name, bytes, reply, outcome] of [
    ['clean.png', VALID_PNG, 'stream: OK\0', 'clean'],
    ['clean.jpg', VALID_JPG, 'stream: OK\0', 'clean'],
    ['clean.pdf', pdf, 'stream: OK\0', 'clean'],
    ['blocked.pdf', pdf, 'stream: Synthetic.Signature FOUND\0', 'blocked'],
    ['scanner-error.jpg', VALID_JPG, 'stream: scan failed ERROR\0', 'unavailable'],
    ['truncated.png', VALID_PNG, 'stream: OK', 'unavailable'],
    ['ambiguous.png', VALID_PNG, 'stream: OK\0extra', 'unavailable'],
    ['oversized.png', VALID_PNG, 'x'.repeat(1025), 'unavailable'],
    ['timeout.pdf', pdf, null, 'unavailable'],
  ] as const) {
    await t.test(name, async () => {
      const command = Buffer.from('zINSTREAM\0');
      const size = Buffer.alloc(4);
      size.writeUInt32BE(bytes.length);
      const expected = Buffer.concat([command, size, bytes, Buffer.alloc(4)]);
      const received: Buffer[] = [];
      let length = 0;
      const server = createServer(socket => {
        socket.on('data', chunk => {
          received.push(chunk);
          length += chunk.length;
          if (length === expected.length && reply !== null) {
            socket.write(reply.slice(0, 4));
            socket.end(reply.slice(4));
          }
        });
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const address = server.address();
        assert.ok(address && typeof address === 'object');
        const scanner = createClamdScanner(address.port, reply === null ? 250 : 3000);
        const validating = validatePilotAttachment(bytes, name, scanner);
        if (outcome === 'clean') assert.equal((await validating).fileName, name);
        else await assert.rejects(validating, outcome === 'blocked' ? /did not pass/ : /could not be security-checked/);
        assert.deepEqual(Buffer.concat(received), expected);
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });
  }
});

test('local ClamAV smoke accepts each supported format and detects the harmless EICAR test string', {
  skip: !process.env.VOWLY_TEST_CLAMD_PORT,
}, async () => {
  const scanner = createClamdScanner(Number(process.env.VOWLY_TEST_CLAMD_PORT));
  for (const [bytes, name] of [
    [VALID_PNG, 'quote.png'], [VALID_JPG, 'quote.jpg'], [await createPdf(1), 'quote.pdf'],
  ] as const) {
    assert.equal((await validatePilotAttachment(bytes, name, scanner)).fileName, name);
  }
  const marker = ['X5O!P%@AP[4', '\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');
  const bytes = Buffer.from(marker);
  const { createHash } = await import('node:crypto');
  assert.deepEqual(await scanner.scan({
    bytes, mimeType: 'application/pdf', sha256: createHash('sha256').update(bytes).digest('hex'),
  }), { clean: false });
});

async function getUnusedLocalPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

test('waitForClamdReady handles delayed readiness, enforces per-attempt timeouts and deadline, and recovers after degraded startup', async (t) => {
  await t.test('delayed readiness succeeds once clamd starts answering zPING with PONG', async () => {
    const port = await getUnusedLocalPort();
    let server: ReturnType<typeof createServer> | null = null;

    setTimeout(() => {
      server = createServer((socket) => {
        const chunks: Buffer[] = [];
        socket.on('data', (chunk) => {
          chunks.push(chunk);
          const req = Buffer.concat(chunks).toString('latin1');
          if (req === 'zPING\0') {
            socket.end('PONG\0');
          } else if (req.startsWith('zINSTREAM\0') && Buffer.concat(chunks).subarray(-4).equals(Buffer.alloc(4))) {
            socket.end('stream: OK\0');
          }
        });
      });
      server.listen(port, '127.0.0.1');
    }, 120);

    try {
      const readiness = await waitForClamdReady({
        port,
        deadlineMs: 3_000,
        attemptTimeoutMs: 150,
        pollIntervalMs: 30,
      });
      assert.equal(readiness.ready, true);
      assert.ok(readiness.attempts >= 2);
      const scanner = createClamdScanner(port, 3_000);
      assert.equal((await validatePilotAttachment(VALID_PNG, 'delayed.png', scanner)).fileName, 'delayed.png');
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  await t.test('individual zPING connection timeout fails fast and waitForClamdReady stops at the readiness deadline', async () => {
    const sockets: Array<import('node:net').Socket> = [];
    const silentServer = createServer((socket) => {
      sockets.push(socket);
      // Accept TCP connection but never reply to exercise per-attempt timeout.
    });
    await new Promise<void>((resolve) => silentServer.listen(0, '127.0.0.1', resolve));
    const address = silentServer.address();
    assert.ok(address && typeof address === 'object');

    try {
      const startSingle = Date.now();
      const single = await pingClamd(address.port, 80);
      assert.equal(single.ready, false);
      assert.equal(single.reason, 'scan_timeout');
      assert.ok(Date.now() - startSingle < 500);

      const startGate = Date.now();
      const readiness = await waitForClamdReady({
        port: address.port,
        deadlineMs: 260,
        attemptTimeoutMs: 70,
        pollIntervalMs: 40,
      });
      const elapsed = Date.now() - startGate;
      assert.equal(readiness.ready, false);
      assert.equal(readiness.lastFailureReason, 'scan_timeout');
      assert.ok(readiness.attempts >= 2);
      assert.ok(elapsed >= 200 && elapsed < 750, `Expected bounded readiness stop, got ${elapsed}ms`);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => silentServer.close(() => resolve()));
    }
  });

  await t.test('rejects malformed zPING replies and recovers after degraded startup without restart', async () => {
    const port = await getUnusedLocalPort();
    let mode: 'malformed' | 'pong_and_scan' = 'malformed';
    const failures: string[] = [];

    // 1. Degraded startup with nothing listening reaches deadline cleanly.
    const unavailable = await waitForClamdReady({
      port,
      deadlineMs: 90,
      attemptTimeoutMs: 50,
      pollIntervalMs: 20,
    });
    assert.equal(unavailable.ready, false);
    assert.equal(unavailable.lastFailureReason, 'connect_error');

    const scanner = createClamdScanner(port, 500, 150, ({ reason }) => failures.push(reason));
    await assert.rejects(
      () => validatePilotAttachment(VALID_PNG, 'while-down.png', scanner),
      /could not be security-checked/,
    );
    assert.equal(failures[0], 'connect_error');

    // 2. Malformed PONG reply (missing NUL or oversized garbage) never counts as ready.
    const server = createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on('data', (chunk) => {
        chunks.push(chunk);
        const buf = Buffer.concat(chunks);
        if (buf.toString('latin1') === 'zPING\0') {
          if (mode === 'malformed') socket.end('PONG');
          else socket.end('PONG\0');
        } else if (buf.subarray(0, 10).toString('latin1') === 'zINSTREAM\0' && buf.subarray(-4).equals(Buffer.alloc(4))) {
          socket.end('stream: OK\0');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

    try {
      const malformedPing = await pingClamd(port, 200);
      assert.equal(malformedPing.ready, false);
      assert.equal(malformedPing.reason, 'malformed_response');

      // 3. Recovery after degraded startup: once clamd answers PONG\0 and stream: OK\0, scans succeed on existing scanner.
      mode = 'pong_and_scan';
      assert.deepEqual(await pingClamd(port, 200), { ready: true });
      const pdf = await createPdf(2);
      assert.equal((await validatePilotAttachment(pdf, 'recovered.pdf', scanner)).pageCount, 2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
