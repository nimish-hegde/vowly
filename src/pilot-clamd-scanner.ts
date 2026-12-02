import { createConnection } from 'node:net';
import type { AttachmentScanner } from './pilot-attachment-validation.ts';

const CLEAN = Buffer.from('stream: OK\0');
const PONG = Buffer.from('PONG\0');
const PING = Buffer.from('zPING\0');
const MAX_REPLY_BYTES = 1024;
const DEFAULT_CONNECT_TIMEOUT_MS = 3_000;
const DEFAULT_READINESS_DEADLINE_MS = 60_000;
const DEFAULT_PING_TIMEOUT_MS = 2_000;
const DEFAULT_POLL_INTERVAL_MS = 500;

export type ClamdFailureReason =
  | 'connect_error'
  | 'connect_timeout'
  | 'scan_timeout'
  | 'malformed_response'
  | 'premature_close';

export interface ClamdReadinessOptions {
  port?: number;
  deadlineMs?: number;
  attemptTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ClamdReadinessResult {
  ready: boolean;
  attempts: number;
  elapsedMs: number;
  lastFailureReason?: ClamdFailureReason;
}

interface ClamdCommandOptions {
  port: number;
  connectTimeoutMs: number;
  deadlineMs: number;
  onWrite: (socket: ReturnType<typeof createConnection>, markSent: () => void, fail: (reason: ClamdFailureReason) => void) => void;
}

function sendLoopbackCommand<T>(
  options: ClamdCommandOptions,
  parseReply: (response: Buffer) => T | null,
): Promise<{ ok: true; value: T } | { ok: false; reason: ClamdFailureReason }> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port: options.port });
    let response = Buffer.alloc(0);
    let sent = false;
    let connected = false;
    let settled = false;

    const connectTimer = setTimeout(() => {
      if (!connected) fail('connect_timeout');
    }, Math.max(1, options.connectTimeoutMs));

    const deadlineTimer = setTimeout(() => {
      fail('scan_timeout');
    }, Math.max(1, options.deadlineMs));

    function settle(result: { ok: true; value: T } | { ok: false; reason: ClamdFailureReason }) {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      clearTimeout(deadlineTimer);
      socket.destroy();
      resolve(result);
    }

    function fail(reason: ClamdFailureReason) {
      settle({ ok: false, reason });
    }

    socket.on('error', () => fail('connect_error'));
    socket.on('close', () => {
      if (!settled && !socket.readableEnded) fail('premature_close');
    });
    socket.on('connect', () => {
      connected = true;
      clearTimeout(connectTimer);
      options.onWrite(
        socket,
        () => {
          sent = true;
        },
        fail,
      );
    });
    socket.on('data', (chunk) => {
      if (response.length + chunk.length > MAX_REPLY_BYTES) {
        fail('malformed_response');
        return;
      }
      response = Buffer.concat([response, chunk]);
    });
    socket.on('end', () => {
      if (!sent) {
        fail('premature_close');
        return;
      }
      const parsed = parseReply(response);
      if (parsed === null) {
        fail('malformed_response');
        return;
      }
      settle({ ok: true, value: parsed });
    });
  });
}

/**
 * Probes the loopback-only clamd daemon with a single zPING command and enforces
 * both a TCP connect timeout and an overall response deadline.
 */
export async function pingClamd(
  port = 3310,
  timeoutMs = DEFAULT_PING_TIMEOUT_MS,
): Promise<{ ready: true } | { ready: false; reason: ClamdFailureReason }> {
  const boundedTimeout = Math.max(1, timeoutMs);
  const result = await sendLoopbackCommand(
    {
      port,
      connectTimeoutMs: boundedTimeout,
      deadlineMs: boundedTimeout,
      onWrite: (socket, markSent, fail) => {
        socket.write(PING, (error) => {
          if (error) fail('connect_error');
          else markSent();
        });
      },
    },
    (response) => (response.equals(PONG) ? true : null),
  );
  return result.ok ? { ready: true } : { ready: false, reason: result.reason };
}

/**
 * Waits until loopback clamd responds with exact PONG\0 or until the absolute
 * readiness deadline expires, enforcing individual connection timeouts per attempt.
 */
export async function waitForClamdReady(
  options: ClamdReadinessOptions = {},
): Promise<ClamdReadinessResult> {
  const port = options.port ?? 3310;
  const deadlineMs = options.deadlineMs ?? DEFAULT_READINESS_DEADLINE_MS;
  const attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const start = Date.now();
  const hardDeadline = start + Math.max(1, deadlineMs);
  let attempts = 0;
  let lastFailureReason: ClamdFailureReason | undefined;

  while (true) {
    const remainingMs = hardDeadline - Date.now();
    if (remainingMs <= 0) {
      return {
        ready: false,
        attempts,
        elapsedMs: Date.now() - start,
        lastFailureReason: lastFailureReason ?? 'scan_timeout',
      };
    }

    attempts += 1;
    const probeTimeout = Math.max(1, Math.min(attemptTimeoutMs, remainingMs));
    const probe = await pingClamd(port, probeTimeout);
    if (probe.ready) {
      return {
        ready: true,
        attempts,
        elapsedMs: Date.now() - start,
      };
    }
    lastFailureReason = probe.reason;

    const remainingAfterProbe = hardDeadline - Date.now();
    if (remainingAfterProbe <= 0) {
      return {
        ready: false,
        attempts,
        elapsedMs: Date.now() - start,
        lastFailureReason,
      };
    }
    if (pollIntervalMs > 0) {
      await sleep(Math.min(pollIntervalMs, remainingAfterProbe));
    }
  }
}

// clamd has no transport authentication. Only the scanner in this instance
// may receive uploads. The browser and deployment environment cannot set a host.
export function createClamdScanner(
  port = 3310,
  deadlineMs = 15_000,
  connectTimeoutMs = Math.min(DEFAULT_CONNECT_TIMEOUT_MS, deadlineMs),
  onFailure?: (failure: { reason: ClamdFailureReason }) => void,
): AttachmentScanner {
  return {
    async scan({ bytes }) {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      const result = await sendLoopbackCommand<{ clean: boolean }>(
        {
          port,
          connectTimeoutMs: Math.max(1, Math.min(connectTimeoutMs, deadlineMs)),
          deadlineMs: Math.max(1, deadlineMs),
          onWrite: (socket, markSent, fail) => {
            // INSTREAM accepts a big-endian length, the bytes, then a zero length.
            socket.write('zINSTREAM\0');
            socket.write(length);
            socket.write(bytes);
            socket.write(Buffer.alloc(4), (error) => {
              if (error) fail('connect_error');
              else markSent();
            });
          },
        },
        (response) => {
          if (response.equals(CLEAN)) return { clean: true };
          if (/^stream: [^\x00-\x1f]+ FOUND\x00$/.test(response.toString('latin1'))) {
            return { clean: false };
          }
          return null;
        },
      );
      if (result.ok) return result.value;
      onFailure?.({ reason: result.reason });
      throw new Error('Security scanner unavailable.');
    },
  };
}
