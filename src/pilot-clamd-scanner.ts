import { createConnection } from 'node:net';
import type { AttachmentScanner } from './pilot-attachment-validation.ts';

const CLEAN = Buffer.from('stream: OK\0');
const MAX_REPLY_BYTES = 1024;

// clamd has no transport authentication. Only the scanner in this instance
// may receive uploads. The browser and deployment environment cannot set a host.
export function createClamdScanner(port = 3310, deadlineMs = 15_000): AttachmentScanner {
  return {
    scan({ bytes }) {
      return new Promise((resolve, reject) => {
        const socket = createConnection({ host: '127.0.0.1', port });
        const deadline = setTimeout(fail, deadlineMs);
        let response = Buffer.alloc(0);
        let sent = false;

        function fail() {
          socket.destroy();
          reject(new Error('Security scanner unavailable.'));
        }

        socket.on('error', fail);
        socket.on('close', () => {
          clearTimeout(deadline);
          if (!socket.readableEnded) fail();
        });
        socket.on('connect', () => {
          // INSTREAM accepts a big-endian length, the bytes, then a zero length.
          const length = Buffer.alloc(4);
          length.writeUInt32BE(bytes.length);
          socket.write('zINSTREAM\0');
          socket.write(length);
          socket.write(bytes);
          socket.write(Buffer.alloc(4), (error) => {
            if (error) fail();
            else sent = true;
          });
        });
        socket.on('data', chunk => {
          if (response.length + chunk.length > MAX_REPLY_BYTES) return fail();
          response = Buffer.concat([response, chunk]);
        });
        socket.on('end', () => {
          if (!sent) return fail();
          if (response.equals(CLEAN)) resolve({ clean: true });
          else if (/^stream: [^\x00-\x1f]+ FOUND\x00$/.test(response.toString('latin1'))) {
            resolve({ clean: false });
          } else fail();
        });
      });
    },
  };
}
