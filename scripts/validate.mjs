/** Validación de integridad de los artefactos publicados. */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'out');
const readJson = async (name) => JSON.parse(await fs.readFile(path.join(OUT, name), 'utf8'));

const catalog = await readJson('catalog.json');
const index = await readJson('index.json');
const manifest = await readJson('manifest.json');

const problems = [];
const titles = [...catalog.movies, ...catalog.series];

if (catalog.meta.schema !== 'pivote-catalog/1.0.0') problems.push('schema inválido');
if (titles.length !== catalog.meta.counts.total) problems.push('counts.total no coincide');
if (index.items.length !== titles.length) problems.push('índice incompleto');

const slugs = new Set();
for (const title of titles) {
  const key = `${title.type}:${title.slug}`;
  if (slugs.has(key)) problems.push(`duplicado ${key}`);
  slugs.add(key);
  if (/\/anime\//.test(title.url)) problems.push(`anime filtrado incorrectamente: ${title.url}`);
  if (!title.id || !title.title || !title.url) problems.push(`campos obligatorios faltantes: ${key}`);
  if (!['movie', 'series'].includes(title.type)) problems.push(`tipo inválido: ${key}`);
  if (title.type === 'series' && title.seasonsCount > 0 && title.seasons.length === 0) {
    problems.push(`temporadas sin episodios: ${key}`);
  }
}

for (let i = 1; i < catalog.movies.length; i++) {
  const prev = catalog.movies[i - 1];
  const curr = catalog.movies[i];
  if (prev.title.localeCompare(curr.title, 'es', { sensitivity: 'base' }) > 0) {
    problems.push(`orden inválido en películas: ${prev.title} > ${curr.title}`);
    break;
  }
}

for (const file of manifest.files) {
  const raw = await fs.readFile(path.join(OUT, path.basename(file.key)), 'utf8');
  const sha = crypto.createHash('sha256').update(raw).digest('hex');
  if (sha !== file.sha256) problems.push(`hash inválido: ${file.key}`);
  if (Buffer.byteLength(raw) !== file.bytes) problems.push(`tamaño inválido: ${file.key}`);
}

if (problems.length) {
  console.error(`VALIDACIÓN FALLIDA (${problems.length}):`);
  for (const p of problems.slice(0, 30)) console.error(' -', p);
  process.exit(1);
}
console.log('VALIDACIÓN OK', catalog.meta.counts, catalog.meta.coverage);
