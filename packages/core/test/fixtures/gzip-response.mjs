import { gzipSync } from 'node:zlib';

// Leave the response open so a reader waiting for EOF would hit its deadline.
export function sendOpenGzip(response) {
  response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' });
  response.write(gzipSync('a'.repeat(4096)));
}
