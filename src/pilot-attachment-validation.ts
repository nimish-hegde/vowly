import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import { imageSize } from 'image-size';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';

export const PILOT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const PILOT_ATTACHMENT_MAX_PDF_PAGES = 10;
export const PILOT_ATTACHMENT_MAX_IMAGE_PIXELS = 20_000_000;
export const PILOT_ALLOWED_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
] as const;

export type PilotAttachmentMimeType = (typeof PILOT_ALLOWED_MIME_TYPES)[number];

const ALLOWED_MIME_SET = new Set<string>(PILOT_ALLOWED_MIME_TYPES);

const FORBIDDEN_PDF_KEYS = new Set([
  'JavaScript',
  'JS',
  'OpenAction',
  'AA',
  'Launch',
  'RichMedia',
  'EmbeddedFile',
  'EmbeddedFiles',
  'XFA',
  'Encrypt',
  'SubmitForm',
  'ImportData',
]);

const FORBIDDEN_PDF_ACTION_VALUES = new Set([
  'JavaScript',
  'Launch',
  'RichMedia',
  'EmbeddedFile',
  'SubmitForm',
  'ImportData',
]);

export interface AttachmentScanner {
  scan(input: {
    bytes: Buffer;
    mimeType: PilotAttachmentMimeType;
    sha256: string;
  }): Promise<{ clean: boolean; reason?: string }>;
}

export class AttachmentValidationError extends Error {}

export interface ValidatedPilotAttachment {
  fileName: string;
  mimeType: PilotAttachmentMimeType;
  sizeBytes: number;
  sha256: string;
  pageCount: number | null;
}

/**
 * Production uploads remain disabled until a real malware scanner implementation
 * is configured and explicitly verified via VOWLY_ATTACHMENT_SCANNER_VERIFIED=true.
 * Never silently defaults to an allow-all stub.
 */
export function createFailClosedAttachmentScanner(
  env: NodeJS.ProcessEnv = process.env,
  configuredScanner?: AttachmentScanner,
): AttachmentScanner | null {
  if (env.VOWLY_ATTACHMENT_SCANNER_VERIFIED !== 'true' || !configuredScanner) {
    return null;
  }
  return configuredScanner;
}

export function sanitizeAttachmentFileName(
  rawFileName: string | undefined,
  mimeType: PilotAttachmentMimeType,
): string {
  const defaultExtension = mimeType === 'application/pdf'
    ? 'pdf'
    : mimeType === 'image/png'
      ? 'png'
      : 'jpg';
  const stripped = basename((rawFileName ?? '').replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  const safeBase = stripped && stripped !== '.' && stripped !== '..'
    ? stripped
    : `quote.${defaultExtension}`;
  const trimmed = safeBase.slice(0, 200).toWellFormed().trim();
  return trimmed || `quote.${defaultExtension}`;
}

function pdfNameText(name: PDFName): string {
  return name.decodeText();
}

function findForbiddenPdfContent(
  value: unknown,
  seen: Set<unknown>,
  depth = 0,
): string | null {
  if (!value || typeof value !== 'object' || seen.has(value) || depth > 256) {
    return null;
  }
  seen.add(value);
  if (value instanceof PDFDict) {
    for (const [key, entry] of value.entries()) {
      const keyName = pdfNameText(key);
      if (FORBIDDEN_PDF_KEYS.has(keyName)) {
        return keyName;
      }
      if (
        (keyName === 'S' || keyName === 'Subtype' || keyName === 'Type') &&
        entry instanceof PDFName &&
        FORBIDDEN_PDF_ACTION_VALUES.has(pdfNameText(entry))
      ) {
        return pdfNameText(entry);
      }
      const nested = findForbiddenPdfContent(entry, seen, depth + 1);
      if (nested) return nested;
    }
  } else if (value instanceof PDFArray) {
    for (let i = 0; i < value.size(); i++) {
      const nested = findForbiddenPdfContent(value.get(i), seen, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

export async function validatePilotAttachment(
  bytes: Buffer,
  rawFileName: string | undefined,
  scanner: AttachmentScanner,
): Promise<ValidatedPilotAttachment> {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new AttachmentValidationError('Select a non-empty PDF, PNG, or JPEG file.');
  }
  if (bytes.length > PILOT_ATTACHMENT_MAX_BYTES) {
    throw new AttachmentValidationError('Files must be 10 MB or smaller.');
  }

  const detected = await fileTypeFromBuffer(bytes);
  if (!detected || !ALLOWED_MIME_SET.has(detected.mime)) {
    throw new AttachmentValidationError('Unsupported file format. Upload a PDF, PNG, or JPEG file.');
  }
  const mimeType = detected.mime as PilotAttachmentMimeType;

  let pageCount: number | null = null;

  if (mimeType === 'image/png' || mimeType === 'image/jpeg') {
    let dimensions: ReturnType<typeof imageSize>;
    try {
      dimensions = imageSize(bytes);
    } catch {
      throw new AttachmentValidationError('The image file could not be read. Upload a valid PNG or JPEG image.');
    }
    const expectedImageType = mimeType === 'image/png' ? 'png' : 'jpg';
    const width = dimensions.width ?? 0;
    const height = dimensions.height ?? 0;
    if (dimensions.type !== expectedImageType || width <= 0 || height <= 0) {
      throw new AttachmentValidationError('The image file could not be read. Upload a valid PNG or JPEG image.');
    }
    if (width * height > PILOT_ATTACHMENT_MAX_IMAGE_PIXELS) {
      throw new AttachmentValidationError('Images must be 20 megapixels or smaller.');
    }
  } else {
    let pdfDoc: PDFDocument;
    let pages: number;
    try {
      pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: false });
      pages = pdfDoc.getPageCount();
      const seen = new Set<unknown>();
      for (const [, indirectObject] of pdfDoc.context.enumerateIndirectObjects()) {
        const forbidden = findForbiddenPdfContent(indirectObject, seen);
        if (forbidden) {
          throw new AttachmentValidationError(
            'This PDF contains scripts, embedded files, or active actions that cannot be uploaded.',
          );
        }
      }
    } catch (error) {
      if (error instanceof AttachmentValidationError) throw error;
      if (error instanceof Error && /encrypt/i.test(error.message)) {
        throw new AttachmentValidationError('Password-protected or encrypted PDFs are not supported.');
      }
      throw new AttachmentValidationError('This PDF could not be read. Export or save a clean copy and try again.');
    }
    if (pages < 1) {
      throw new AttachmentValidationError('The PDF has no pages.');
    }
    if (pages > PILOT_ATTACHMENT_MAX_PDF_PAGES) {
      throw new AttachmentValidationError('PDF files must be 10 pages or fewer.');
    }
    pageCount = pages;
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');

  let scanResult: { clean: boolean; reason?: string };
  try {
    scanResult = await scanner.scan({ bytes, mimeType, sha256 });
  } catch {
    throw new AttachmentValidationError('The uploaded file could not be security-checked. Please try again later.');
  }
  if (!scanResult || scanResult.clean !== true) {
    throw new AttachmentValidationError(
      scanResult?.reason?.trim() || 'The uploaded file did not pass security checks and was rejected.',
    );
  }

  return {
    fileName: sanitizeAttachmentFileName(rawFileName, mimeType),
    mimeType,
    sizeBytes: bytes.length,
    sha256,
    pageCount,
  };
}
