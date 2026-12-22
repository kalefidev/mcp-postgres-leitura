#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { lerConfig } from './banco.js';
import { exigirPapelDeLeitura } from './esquema.js';
import { criarServidor } from './servidor.js';

try {
  const config = lerConfig(process.env);
  await exigirPapelDeLeitura(config);
  // Atende a especificação 2026-07-28 e, pela mesma entrada, clientes 2025-11-25.
  serveStdio(() => criarServidor(config));
} catch (erro) {
  console.error(`mcp-postgres-leitura: ${(erro as Error).message}`);
  process.exitCode = 1;
}
