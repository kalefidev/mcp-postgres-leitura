// Gera pacote/, o conteúdo do zip da Lambda.
import { cpSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('pacote', { recursive: true, force: true });
await build({
  entryPoints: ['src/lambda.ts'],
  outfile: 'pacote/dist/lambda.mjs',
  bundle: true,
  minify: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  external: ['@aws-sdk/*', 'pg-native'], // o SDK da AWS já vem na Lambda; pg-native é opcional
  // As dependências CommonJS ainda usam require e __dirname (o parser acha o .wasm por ele).
  banner: {
    js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url),__dirname=import.meta.dirname,__filename=import.meta.filename;",
  },
});
cpSync('node_modules/libpg-query/wasm/libpg-query.wasm', 'pacote/dist/libpg-query.wasm');
cpSync('package.json', 'pacote/package.json'); // o servidor lê a versão dele
