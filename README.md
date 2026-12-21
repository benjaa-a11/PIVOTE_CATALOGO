# Pivote · Catálogo Pelisplushd

Extractor profesional y API ligera para publicar **todo el catálogo** de `https://pelisplushd.bz/`
en JSON normalizado, **excluyendo anime**. El scrape **nunca corre automáticamente**: solo se
ejecuta cuando se dispara explícitamente el endpoint administrativo o el runner local.

## Qué produce

| Artefacto | Contenido |
|---|---|
| `out/catalog.json` | Catálogo completo: `meta`, `movies`, `series`. |
| `out/movies.json` | `{ meta, items }` solo películas. |
| `out/series.json` | `{ meta, items }` solo series. |
| `out/index.json` | Índice ligero para búsqueda rápida (id, slug, título, año, rating, poster, URL). |
| `out/manifest.json` | Tamaño y SHA-256 de cada artefacto, para verificación. |
| `titles/{movie\|series}/{slug}.json` | Ficha individual por título (consulta O(1) en R2). |

Esquema: `pivote-catalog/1.0.0`.

### Campos por título

`id`, `slug`, `type`, `title`, `originalTitle`, `year`, `releaseDate`, `duration`, `url`,
`images` (`poster`, `hero`, `thumbnail`), `rating` (`value`, `raw`, `scale`, `source`), `views`,
`synopsis`, `genres`, `countries`, `directors`, `writers`, `cast`, `productionCompanies`,
`language`, `trailer` (`youtubeId`, `embedUrl`), `servers`, `seasons`, `seasonsCount`,
`episodesCount`, `scrapedAt`, `checksum`.

Cada episodio incluye `season`, `number`, `title`, `description`, `image`, `duration`,
`premiere`, `url`, `hash` y `servers`.

> **Duración:** el sitio no publica duración de películas (`duration` queda `null`). Sí se
> captura `duration` de episodios cuando el endpoint AJAX lo expone. Los ratings ausentes
> también quedan `null` en lugar de inventarse.

### Descubrimiento

- Películas: `/peliculas?page=1..675` → ~24 ítems/página (~16 200 títulos).
- Series: `/series?page=1..155` → ~24 ítems/página (~3 720 títulos).
- Se filtra por ruta canónica: se aceptan `/pelicula/...` y `/serie/...`; se descarta `/anime/...`.
- Los doramas publicados bajo `/serie/...` se tratan como series.

No se usa el `sitemap.xml`: está limitado a 500 URLs por tipo y dejaría fuera casi todo el catálogo.

## Arquitectura

```
Cloudflare Worker (API pública + trigger admin)
        │
        ├── Workflow "pivote-catalog-scrape"  ← POST /api/scrape (token)
        │       ├── 01 init        → cuenta páginas, guarda lote 0
        │       ├── 02 discover    → lotes de 12 páginas → shards NDJSON en R2
        │       ├── 03 queue       → dedupe y colas de 40 títulos
        │       ├── 04 enrich      → fichas + episodios (concurrencia acotada)
        │       └── 05 assemble    → catálogo, índice, manifiesto y fichas individuales
        │
        ├── R2  `pivote-catalog`    → shards y artefactos grandes
        └── KV  `CATALOG_CACHE`     → estado, último run, índice, manifiesto
```

El core (`src/core/`) es puro y reutilizable: corre igual en Workers que en Node. Los pasos del
Workflow devuelven solo resúmenes pequeños; los datos viajan en R2 para no superar el límite de
1 MiB por resultado de step. Hay reintentos con backoff exponencial y `Retry-After`.

**Sin `[triggers] cron`.** No hay scraping periódico.

## Modos

- `full` (por defecto): fichas + temporadas/episodios + servidores por episodio (~70 000 requests).
- `lite`: omite el endpoint AJAX de episodios. Mucho más rápido; ideal para primera carga.

## Uso local

Requiere Node ≥ 22.6 (se validó con Node 26). En Windows, si PowerShell bloquea `npm.ps1`, usa
`npm.cmd` y `npx.cmd`.

```powershell
npm.cmd install
npx.cmd tsc --noEmit
npm.cmd test
node scripts/smoke.mjs
```

Prueba acotada contra la web real (2 páginas, 40 fichas):

```powershell
node scripts/scrape.mjs --sample=40 --pages=2 --mode=full --job=smoke-local
```

Scrape completo local (reanudable: repele el mismo `--job` si se interrumpe):

```powershell
node scripts/scrape.mjs --mode=full --job=full-20261221
npm.cmd run validate
```

Validación de integridad (conteos, duplicados, orden, ausencia de anime y hashes del manifiesto):

```powershell
npm.cmd run validate
```

## Despliegue en Cloudflare

1. Crear el bucket R2:

   ```powershell
   npx.cmd wrangler r2 bucket create pivote-catalog
   ```

2. Crear el namespace KV y copiar el `id` devuelto a `wrangler.toml`
   (reemplazar `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`). El nombre del Worker es `catalogo`
   para coincidir con el nombre esperado por Cloudflare Builds:

   ```powershell
   npx.cmd wrangler kv namespace create CATALOG_CACHE
   ```

   Alternativa con auto-actualización del config:

   ```powershell
   npx.cmd wrangler kv namespace create CATALOG_CACHE --binding CATALOG_CACHE --update-config
   ```

3. Autenticar y definir el secreto administrativo:

   ```powershell
   npx.cmd wrangler login
   npx.cmd wrangler secret put ADMIN_TOKEN
   ```

4. Verificar el bundle sin publicar:

   ```powershell
   npx.cmd wrangler deploy --dry-run --outdir dist
   ```

5. Desplegar:

   ```powershell
   npm.cmd run deploy
   ```

   Equivalentemente: `npx.cmd wrangler deploy`.

> Para CI, usa `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` en lugar de `wrangler login`.
> Nunca subas `ADMIN_TOKEN` al repositorio. En GitHub Actions, esos dos valores se configuran
> como secrets del repo; en Cloudflare Builds ya los aporta la plataforma.
>
> Después del deploy define el token administrativo una sola vez:
>
> ```powershell
> npx.cmd wrangler secret put ADMIN_TOKEN --name catalogo
> ```

### Recomendación de plan

Un scrape `full` hace decenas de miles de subpeticiones. El plan Free no alcanza los límites
necesarios (1 024 steps y 50 subrequests/request). Se recomienda **Workers Paid** con
`workflows.limits.steps = 25000` y `limits.subrequests = 10000000`, tal como viene en
`wrangler.toml`. El plan Paid permite hasta 300 000 ms de CPU por invocación.

## API

Base: `https://<tu-worker>.<tu-subdominio>.workers.dev`

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/`, `/health` | Info del servicio y lista de endpoints. |
| GET | `/api/meta` | `meta` del catálogo actual. |
| GET | `/api/status` | Estado del job, último run y manifiesto. |
| GET | `/api/search?q=&type=&year=&limit=&offset=` | Búsqueda sobre el índice ligero. |
| GET | `/api/index` | Índice completo. |
| GET | `/api/catalog` | Catálogo completo. |
| GET | `/api/catalog/movies` | Películas. |
| GET | `/api/catalog/series` | Series. |
| GET | `/api/title/:type/:slug` | Ficha individual. |
| GET | `/api/file/:name` | `catalog.json`, `movies.json`, `series.json`, `index.json`, `manifest.json`. |
| POST | `/api/scrape` | **Dispara un scrape manual** (requiere token). |
| GET | `/api/scrape/:id` | Estado durable del workflow. |
| POST | `/api/scrape/:id/cancel` | Cancela el job manualmente. |

Todas las respuestas de archivos usan `ETag`, `Cache-Control` y devuelven `304` con
`If-None-Match`. CORS se abre por defecto; define `ALLOWED_ORIGIN` para restringirlo.

### Disparar un scrape (manual)

```powershell
$token = "TU_ADMIN_TOKEN"
$body = @{ mode = "full" } | ConvertTo-Json -Compress

$job = Invoke-RestMethod -Method Post `
  -Uri "https://<tu-worker>.<tu-subdominio>.workers.dev/api/scrape" `
  -Headers @{ Authorization = "Bearer $token" } `
  -ContentType "application/json" -Body $body

$job.jobId
```

Con `curl`:

```bash
curl -X POST https://<tu-worker>.<tu-subdominio>.workers.dev/api/scrape \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"mode":"full"}'
```

Respuesta `202`:

```json
{
  "ok": true,
  "jobId": "scrape-...",
  "mode": "full",
  "status": "running",
  "statusUrl": "/api/scrape/scrape-...",
  "note": "El scrape NO se ejecuta automáticamente. Solo corre tras esta llamada."
}
```

Consultar estado:

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
  https://<tu-worker>.<tu-subdominio>.workers.dev/api/scrape/<jobId>
```

Si ya hay un job en curso, el endpoint devuelve `409`. Para cancelar:

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" \
  https://<tu-worker>.<tu-subdominio>.workers.dev/api/scrape/<jobId>/cancel
```

## Estructura

```
src/core/         types, config, html, jsonld, http, parse, normalize, pipeline
src/worker/       env (R2/KV adapter), workflow, api (router)
src/index.ts      entrypoint + export del Workflow
scripts/          smoke, scrape, validate
test/             node:test sobre fixtures reales
fixtures/         muestras reales de listados, fichas y episodios
research/         reconnaissance original (no usado en producción)
```

## Notas de operación

- La concurrencia al origen es conservadora (6 fichas/páginas y 4 episodios por ficha).
- Los reintentos cubren `429` y `5xx` con backoff y respeto a `Retry-After`.
- Las fichas se deduplican por `type + slug`; el catálogo se ordena por tipo, título y año.
- `out/manifest.json` permite verificar que ningún artefacto se corrompió.
- Para publicar una versión ya generada localmente, sube `out/*.json` a R2 con las mismas claves
  de `R2_KEYS` y actualiza KV con `KV_KEYS`; el workflow `06-publish` hace exactamente eso.
