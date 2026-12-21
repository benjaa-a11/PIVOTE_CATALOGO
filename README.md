# Pivote · Catálogo Pelisplushd

Extractor profesional y API ligera para publicar **todo el catálogo** de `https://pelisplushd.bz/`
en JSON normalizado, **excluyendo anime**. El scrape **nunca corre automáticamente**: solo se
ejecuta cuando se dispara explícitamente el endpoint administrativo o el runner local.

## Qué produce

| Artefacto | Contenido |
|---|---|
| `out/catalog.json` | Catálogo completo: `meta`, `movies`, `series`. |
| `out/movies.json` | Solo películas. |
| `out/series.json` | Solo series. |
| `out/index.json` | Índice ligero para búsqueda rápida (id, slug, título, año, rating, poster, URL). |
| `out/manifest.json` | Tamaño y SHA-256 de cada artefacto, para verificación. |
| `title:<type>:<slug>` | Ficha individual por título (misma convención que la API remota: `GET /api/title/movie/<slug>`). |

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
        ├── engine por lotes (D1: jobs, discovered, titles, episodes)
        │       ├── discover  → lotes de páginas → D1
        │       ├── enrich    → fichas + episodios (concurrencia acotada)
        │       └── assemble  → meta, índice, último run en KV
        ├── D1 `pivote-catalog`   → descubrimiento, fichas, episodios y estado del job
        └── KV `CATALOG_CACHE`    → estado, meta, índice y último run
```

El core (`src/core/`) es puro y reutilizable: corre igual en Workers que en Node. El engine
encadena pasos manuales con `ctx.waitUntil` y un token interno (`X-Internal-Token`); cada
invocación hace un lote pequeño para respetar los límites del plan gratuito.
Hay reintentos con backoff exponencial y `Retry-After`.

**Sin `[triggers] cron`.** No hay scraping periódico.

## Modos

- `full` (por defecto): fichas + temporadas/episodios + servidores por episodio.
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

Scrape completo local (reanudable: reutiliza el mismo `--job` si se interrumpe):

```powershell
node scripts/scrape.mjs --mode=full --job=full-20261221
npm.cmd run validate
```

Validación de integridad (conteos, duplicados, orden, ausencia de anime y hashes del manifiesto):

```powershell
npm.cmd run validate
```

## Despliegue en Cloudflare (plan gratuito)

1. Crear la base D1:

   ```powershell
   npx.cmd wrangler d1 create pivote-catalog
   ```

   El `id` de la base se escribe en `wrangler.toml` (`database_id`). El namespace KV ya
   tiene su `id` (`bf8268a71a6547b8a49af261883593ce`).

2. Autenticar y definir el secreto administrativo:

   ```powershell
   npx.cmd wrangler login
   npx.cmd wrangler secret put ADMIN_TOKEN --name catalogo
   ```

3. Verificar el bundle sin publicar:

   ```powershell
   npx.cmd wrangler deploy --dry-run --outdir dist
   ```

4. Desplegar:

   ```powershell
   npm.cmd run deploy
   ```

   Equivalente: `npx.cmd wrangler deploy`.

> Para CI, usa `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` en lugar de `wrangler login`.
> Nunca subas `ADMIN_TOKEN` al repositorio. En GitHub Actions, esos dos valores se configuran
> como secrets del repo.

## API

Base: `https://<tu-worker>.<tu-subdominio>.workers.dev`

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/`, `/health` | Info del servicio y lista de endpoints. |
| GET | `/admin` | **Panel admin HTML** (token, lanzar scrape, ver/cancelar job). |
| GET | `/api/meta` | `meta` del catálogo actual. |
| GET | `/api/status` | Estado del job, último run y meta. |
| GET | `/api/search?q=&type=&year=&limit=&offset=` | Búsqueda sobre el índice ligero. |
| GET | `/api/index` | Índice completo. |
| GET | `/api/catalog` | Catálogo completo. |
| GET | `/api/catalog/movies` | Películas. |
| GET | `/api/catalog/series` | Series. |
| GET | `/api/title/:type/:slug` | Ficha individual. |
| GET | `/api/file/:name` | `catalog.json`, `movies.json`, `series.json`, `index.json`, `manifest.json`. |
| POST | `/api/scrape` | **Dispara un scrape manual** (requiere token). |
| GET | `/api/scrape/:id` | Estado del job (D1). |
| POST | `/api/scrape/:id/cancel` | Cancela el job manualmente. |
| POST | `/api/scrape/:id/resume` | Reanuda el job si está detenido o falló. |

Todas las respuestas de archivos usan `ETag`, `Cache-Control` y devuelven `304` con
`If-None-Match`. CORS se abre por defecto; define `ALLOWED_ORIGIN` para restringirlo.

### Panel admin (`/admin`)

Página HTML autocontenida (sin CDN) que permite:

1. Introducir el `ADMIN_TOKEN` (solo se usa para llamadas autenticadas).
2. Elegir `full` o `lite` y pulsar **Iniciar scrape** (`POST /api/scrape`).
3. Ver el estado del job en D1 (fase, descubiertos, procesados, errores) con polling cada 2 s.
4. **Cancelar** el job en curso o **Reanudar** si está detenido o falló.

El scrape sigue siendo manual: el worker encadena los pasos con `ctx.waitUntil()` y el
encabezado interno `X-Internal-Token`, por lo que no hay cron ni ejecución automática.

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
  "note": "El scrape NO se ejecuta automáticamente. Avanza por pasos manuales encadenados."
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
src/worker/      env (D1/KV bindings), engine (pasos encadenados), api (router)
src/index.ts     entrypoint
scripts/         smoke, scrape, validate
test/           node:test sobre fixtures reales
fixtures/       muestras reales de listados, fichas y episodios
research/       reconnaissance original (no usado en producción)
```

## Notas de operación

- La concurrencia al origen es conservadora (6 fichas/páginas y 4 episodios por ficha).
- Los reintentos cubren `429` y `5xx` con backoff exponencial y `Retry-After`.
- Las fichas se deduplican por `type + slug`; el catálogo se ordena por tipo, título y año.
- `out/manifest.json` permite verificar que ningún artefacto se corrompió.
- Para publicar una versión ya generada localmente, sube `out/*.json` a D1/KV con las
  mismas claves lógicas de `ARTIFACT_KEYS` y actualiza KV con las claves de `KV_KEYS`.
