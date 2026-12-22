// Recria o banco de exemplo e o papel de leitura.
// Usa DATABASE_ADMIN_URL para criar e tira a senha do papel de DATABASE_URL.
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const { DATABASE_ADMIN_URL, DATABASE_URL } = process.env;
if (!DATABASE_ADMIN_URL || !DATABASE_URL) throw new Error('Defina DATABASE_ADMIN_URL e DATABASE_URL (veja .env.example).');

const { username, password } = new URL(DATABASE_URL);
if (username !== 'mcp_leitor') throw new Error('DATABASE_URL deve usar o papel mcp_leitor, criado por sql/papel.sql.');

const banco = new pg.Client({ connectionString: DATABASE_ADMIN_URL });
await banco.connect();
try {
  for (const arquivo of ['exemplo.sql', 'papel.sql']) {
    await banco.query(await readFile(new URL(`../sql/${arquivo}`, import.meta.url), 'utf8'));
  }
  await banco.query(`ALTER ROLE mcp_leitor PASSWORD ${pg.escapeLiteral(decodeURIComponent(password))}`);
} finally {
  await banco.end();
}
console.log('Banco de exemplo pronto.');
