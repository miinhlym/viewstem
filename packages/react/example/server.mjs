import { context } from 'esbuild';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
const app = await context({
  absWorkingDir: directory, entryPoints: ['main.tsx'], outfile: 'app.js',
  bundle: true, write: false, jsx: 'automatic', format: 'esm',
});
const { port } = await app.serve({ host: '127.0.0.1', port: Number(process.env.PORT ?? 4175), servedir: directory });
console.log('http://localhost:' + port);
