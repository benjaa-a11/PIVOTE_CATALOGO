/** Estructura HTML semántica del panel de administración de Pivote. */

export const ADMIN_BODY = `
<div class="app-shell">
  <aside class="sidebar" id="sidebar" aria-label="Navegación principal">
    <a class="brand" href="/">Pivote</a>
    <nav class="nav-list">
      <button type="button" class="nav-btn" data-view="overview" aria-current="page">
        <span>Resumen y Scrape</span>
      </button>
      <button type="button" class="nav-btn" data-view="explorer">
        <span>Explorador</span>
        <span class="nav-count" id="navTotalCount">0</span>
      </button>
      <button type="button" class="nav-btn" data-view="artifacts">
        <span>Artefactos</span>
        <span class="nav-count" id="navFileCount">0</span>
      </button>
      <button type="button" class="nav-btn" data-view="api">
        <span>API y Referencia</span>
      </button>
    </nav>
    <div class="sidebar-footer">
      <span id="sidebarSchema">Esquema pivote-catalog/1.0.0</span>
      <span>Ejecución manual bajo demanda</span>
    </div>
  </aside>

  <div class="main-col">
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" class="menu-toggle" id="menuToggle" aria-label="Abrir menú de navegación" aria-expanded="false">Menú</button>
        <div class="breadcrumb" aria-label="Ubicación actual">
          <span>Pivote</span>
          <span aria-hidden="true">/</span>
          <span class="breadcrumb-current" id="breadcrumbTitle">Resumen y Scrape</span>
        </div>
      </div>
      <div class="topbar-right">
        <span class="topbar-meta">Acceso libre</span>
        <button type="button" class="btn btn-sm" id="refreshAllBtn">Actualizar</button>
      </div>
    </header>

    <main class="workspace">
      <!-- VISTA 1: RESUMEN Y SCRAPE -->
      <section class="view-panel" id="view-overview" aria-labelledby="heading-overview">
        <div class="page-head">
          <div>
            <h1 class="page-title" id="heading-overview">Catálogo Pelisplushd</h1>
            <p class="page-sub">Control de extracción manual bajo demanda, seguimiento por fases e inspección del índice publicado.</p>
          </div>
          <div class="meta-line" id="catalogMetaLine">
            <span>Sin catálogo publicado</span>
          </div>
        </div>

        <div class="kpi-grid" aria-label="Resumen del catálogo">
          <div class="kpi-cell">
            <span class="kpi-label">Películas</span>
            <span class="kpi-value" id="kpiMovies">0</span>
            <span class="kpi-note" id="kpiMoviesNote">Sección /pelicula</span>
          </div>
          <div class="kpi-cell">
            <span class="kpi-label">Series</span>
            <span class="kpi-value" id="kpiSeries">0</span>
            <span class="kpi-note" id="kpiSeriesNote">Excluye /anime</span>
          </div>
          <div class="kpi-cell">
            <span class="kpi-label">Episodios</span>
            <span class="kpi-value" id="kpiEpisodes">0</span>
            <span class="kpi-note" id="kpiSeasonsNote">0 temporadas</span>
          </div>
          <div class="kpi-cell">
            <span class="kpi-label">Servidores</span>
            <span class="kpi-value" id="kpiServers">0</span>
            <span class="kpi-note" id="kpiStateNote">Estado: inactivo</span>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div>
              <h2 class="panel-title">Extracción local (0 consumo Cloudflare)</h2>
              <p class="panel-desc">Extrae el catálogo completo desde tu PC o GitHub Actions a máxima velocidad sin gastar límites de Cloudflare Workers, y publica directo a KV o importa <code class="inline-code">out/catalog.json</code> aquí.</p>
            </div>
            <div class="row">
              <button type="button" class="btn btn-sm" id="copyLocalCliBtn">Copiar comandos</button>
              <button type="button" class="btn btn-primary btn-sm" id="importFileBtn">Subir out/catalog.json</button>
              <input type="file" id="importFileInput" accept=".json,application/json" hidden>
            </div>
          </div>
          <pre class="code-box" id="localCliSnippet" style="max-height:175px"></pre>
          <p id="importStatusLine" class="notice" style="margin-top:12px" hidden></p>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div>
              <h2 class="panel-title">Control de scrape (en servidor)</h2>
              <p class="panel-desc">Opcional para pruebas rápidas o lotes pequeños bajo demanda (sin cron). Para catálogos completos usa el comando local de arriba.</p>
            </div>
          </div>

          <p id="msg" class="notice" role="alert" style="margin-bottom:14px" hidden></p>

          <div id="panel">
            <div class="row-end">
              <div class="field-group">
                <span class="field-label">Modo de extracción</span>
                <div class="segmented" role="group" aria-label="Modo de extracción">
                  <button type="button" class="seg-btn" id="modeFastBtn" data-mode="fast" aria-pressed="true">fast (ultra rápido)</button>
                  <button type="button" class="seg-btn" id="modeLiteBtn" data-mode="lite" aria-pressed="false">lite (películas + srv)</button>
                  <button type="button" class="seg-btn" id="modeFullBtn" data-mode="full" aria-pressed="false">full (todo + eps)</button>
                </div>
                <select id="mode" hidden aria-hidden="true">
                  <option value="fast" selected>fast</option>
                  <option value="lite">lite</option>
                  <option value="full">full</option>
                </select>
              </div>

              <div class="field-group">
                <label class="field-label" for="pageLimit">Alcance de páginas</label>
                <select class="select" id="pageLimit">
                  <option value="0">Catálogo completo</option>
                  <option value="1">1 página por sección (prueba)</option>
                  <option value="2">2 páginas por sección</option>
                  <option value="5">5 páginas por sección</option>
                  <option value="10">10 páginas por sección</option>
                </select>
              </div>

              <div class="field-group">
                <label class="field-label" for="concurrency">Carriles paralelos</label>
                <select class="select" id="concurrency">
                  <option value="1">1 carril (suave)</option>
                  <option value="2">2 carriles</option>
                  <option value="4" selected>4 carriles (turbo)</option>
                  <option value="6">6 carriles (máximo)</option>
                </select>
              </div>

              <button type="button" class="btn btn-primary" id="start">Iniciar scrape</button>
            </div>

            <div class="row" style="margin-top:12px">
              <label class="check-inline" for="incremental">
                <input type="checkbox" id="incremental">
                <span>Modo incremental (omitir títulos ya extraídos en D1)</span>
              </label>
              <span class="panel-desc" style="margin:0" id="modeHint">fast extrae fichas al máximo y descifra servidores reales al instante al consultar cada título o episodio.</span>
            </div>

            <div class="divider"></div>

            <div class="panel-head" style="margin-bottom:8px">
              <div>
                <h3 class="panel-title">Job actual</h3>
                <p class="panel-desc" id="jobSummaryLine">Sin ningún job activo. Elige un modo y pulsa «Iniciar scrape».</p>
              </div>
              <div class="row" id="jobActions">
                <button type="button" class="btn btn-sm" id="stepNowBtn" hidden>Continuar</button>
                <button type="button" class="btn btn-danger btn-sm" id="cancelBtn" hidden>Cancelar</button>
                <button type="button" class="btn btn-primary btn-sm" id="resumeBtn" hidden>Reanudar</button>
              </div>
            </div>

            <div id="jobProgressWrap" class="job-progress" hidden>
              <div class="job-progress-head">
                <span id="jobProgressLabel">Preparando lote…</span>
                <span class="job-progress-pct" id="jobProgressPct">0%</span>
              </div>
              <div class="job-progress-track" role="progressbar" id="jobProgressBar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
                <div class="job-progress-fill" id="jobProgressFill"></div>
              </div>
            </div>

            <div class="stepper" id="phaseStepper" aria-label="Fases del proceso">
              <div class="step-item" data-phase="discover" data-state="pending">
                <span class="step-num">01</span>
                <span class="step-label">Descubrir</span>
                <span class="step-state">Pendiente</span>
              </div>
              <div class="step-item" data-phase="enrichTitles" data-state="pending">
                <span class="step-num">02</span>
                <span class="step-label">Fichas</span>
                <span class="step-state">Pendiente</span>
              </div>
              <div class="step-item" data-phase="enrichEpisodes" data-state="pending">
                <span class="step-num">03</span>
                <span class="step-label">Episodios</span>
                <span class="step-state">Pendiente</span>
              </div>
              <div class="step-item" data-phase="assemble" data-state="pending">
                <span class="step-num">04</span>
                <span class="step-label">Ensamblar</span>
                <span class="step-state">Pendiente</span>
              </div>
            </div>

            <div id="jobErrorBanner" class="notice notice-error" style="margin-top:12px" hidden></div>

            <div id="jobMetricsGrid" class="job-metrics" hidden>
              <div class="job-metric">
                <span class="job-metric-label">Páginas exploradas</span>
                <span class="job-metric-value" id="jmPages">—</span>
                <span class="job-metric-sub" id="jmPagesSub">Sin datos</span>
              </div>
              <div class="job-metric">
                <span class="job-metric-label">Títulos descubiertos</span>
                <span class="job-metric-value" id="jmDiscovered">0</span>
                <span class="job-metric-sub" id="jmDiscoveredSub">0 películas · 0 series</span>
              </div>
              <div class="job-metric">
                <span class="job-metric-label">Avance y velocidad</span>
                <span class="job-metric-value" id="jmProcessed">0 títulos</span>
                <span class="job-metric-sub" id="jmProcessedSub">0 episodios</span>
              </div>
              <div class="job-metric">
                <span class="job-metric-label">Duración y errores</span>
                <span class="job-metric-value" id="jmDuration">0 s</span>
                <span class="job-metric-sub" id="jmErrorsSub">0 errores</span>
              </div>
            </div>

            <div id="jobFooterMeta" class="job-footer-meta" hidden>
              <span class="mono" id="jmIdLine"></span>
              <span id="jmTimeLine"></span>
            </div>

            <div class="divider"></div>

            <div class="panel-head" style="margin-bottom:12px">
              <h3 class="panel-title">Historial de jobs</h3>
              <button type="button" class="btn btn-sm" id="refreshJobsBtn">Recargar historial</button>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Job ID</th>
                    <th>Modo</th>
                    <th>Fase</th>
                    <th>Estado</th>
                    <th class="col-num">Títulos</th>
                    <th class="col-num">Errores</th>
                    <th class="col-actions">Acciones</th>
                  </tr>
                </thead>
                <tbody id="jobsTableBody">
                  <tr><td colspan="7" style="color:var(--ink-muted);text-align:center;padding:20px">Aún no hay jobs registrados en esta sesión.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <!-- VISTA 2: EXPLORADOR DE CATÁLOGO -->
      <section class="view-panel" id="view-explorer" aria-labelledby="heading-explorer" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title" id="heading-explorer">Explorador de catálogo</h1>
            <p class="page-sub">Búsqueda insensible a acentos sobre el índice ligero con inspección completa de metadatos, servidores y episodios.</p>
          </div>
          <div class="meta-line" id="explorerCountLine">0 resultados</div>
        </div>

        <div class="panel">
          <div class="row-end" style="margin-bottom:18px">
            <div class="field-group" style="flex:1 1 260px">
              <label class="field-label" for="searchInput">Buscar título</label>
              <input class="input" id="searchInput" type="search" placeholder="Ej. Xibalba, Dexter, mas alla…">
            </div>

            <div class="field-group">
              <span class="field-label">Tipo</span>
              <div class="segmented" role="group" aria-label="Filtrar por tipo">
                <button type="button" class="seg-btn" data-type-filter="" aria-pressed="true">Todos</button>
                <button type="button" class="seg-btn" data-type-filter="movie" aria-pressed="false">Películas</button>
                <button type="button" class="seg-btn" data-type-filter="series" aria-pressed="false">Series</button>
              </div>
            </div>

            <div class="field-group" style="width:110px">
              <label class="field-label" for="yearFilter">Año</label>
              <input class="input mono" id="yearFilter" type="text" inputmode="numeric" maxlength="4" placeholder="2026">
            </div>

            <div class="field-group" style="width:170px">
              <label class="field-label" for="sortSelect">Orden</label>
              <select class="select" id="sortSelect">
                <option value="">Por título (A–Z)</option>
                <option value="rating">Mejor rating</option>
                <option value="year">Más recientes</option>
              </select>
            </div>
          </div>

          <div id="explorerEmpty" class="empty-state" hidden>
            <p class="empty-title" id="explorerEmptyTitle">No se encontraron títulos</p>
            <p style="margin:0;font-size:13px" id="explorerEmptyDesc">Ajusta los filtros de búsqueda o ejecuta un scrape desde Resumen y Scrape.</p>
            <button type="button" class="btn btn-sm" id="clearFiltersBtn">Limpiar filtros</button>
          </div>

          <div class="table-wrap" id="explorerTableWrap">
            <table>
              <thead>
                <tr>
                  <th>Título</th>
                  <th>Tipo</th>
                  <th class="col-num">Año</th>
                  <th class="col-num">Rating</th>
                  <th class="col-actions">Ficha</th>
                </tr>
              </thead>
              <tbody id="explorerTableBody"></tbody>
            </table>
          </div>

          <div class="pagination" id="explorerPagination">
            <span id="pageInfo" class="tabular">Mostrando 0 de 0</span>
            <div class="row">
              <button type="button" class="btn btn-sm" id="prevPageBtn" disabled>Anterior</button>
              <button type="button" class="btn btn-sm" id="nextPageBtn" disabled>Siguiente</button>
            </div>
          </div>
        </div>
      </section>

      <!-- VISTA 3: ARTEFACTOS Y COBERTURA -->
      <section class="view-panel" id="view-artifacts" aria-labelledby="heading-artifacts" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title" id="heading-artifacts">Artefactos y cobertura</h1>
            <p class="page-sub">Integridad SHA-256 del manifiesto publicado y métricas reales de completitud de campos.</p>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div>
              <h2 class="panel-title">Cobertura de metadatos</h2>
              <p class="panel-desc" id="coverageSubtitle">Porcentaje de fichas con cada campo normalizado disponible.</p>
            </div>
          </div>
          <div class="meter-list" id="coverageMeters">
            <div class="notice">Sin métricas disponibles todavía.</div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div>
              <h2 class="panel-title">Archivos publicados y manifiesto</h2>
              <p class="panel-desc">Todos los endpoints sirven <code class="inline-code">ETag</code> y responden <code class="inline-code">304 Not Modified</code>.</p>
            </div>
            <a class="btn btn-sm" href="/api/file/manifest.json" target="_blank" rel="noopener">Abrir manifest.json</a>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Artefacto</th>
                  <th class="col-num">Tamaño</th>
                  <th>SHA-256</th>
                  <th class="col-actions">Acciones</th>
                </tr>
              </thead>
              <tbody id="manifestTableBody">
                <tr><td colspan="4" style="color:var(--ink-muted);text-align:center;padding:20px">Sin manifiesto publicado todavía.</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- VISTA 4: API Y REFERENCIA -->
      <section class="view-panel" id="view-api" aria-labelledby="heading-api" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title" id="heading-api">API y consola de pruebas</h1>
            <p class="page-sub">CORS abierto (<code class="inline-code">*</code>) con cabeceras <code class="inline-code">ETag</code> y <code class="inline-code">X-Cache</code> expuestas para consumir desde cualquier dominio o app.</p>
          </div>
          <div class="meta-line">
            <span>CORS *</span>
            <span aria-hidden="true">·</span>
            <span>Sin autenticación</span>
            <span aria-hidden="true">·</span>
            <span>Preflight cacheado 24h</span>
          </div>
        </div>

        <div class="panel">
          <div class="api-grid">
            <div>
              <h2 class="panel-title" style="margin-bottom:12px">Endpoints públicos</h2>
              <div class="endpoint-list" id="endpointList"></div>
            </div>

            <div>
              <div class="panel-head" style="margin-bottom:10px">
                <div>
                  <h2 class="panel-title">Respuesta en vivo</h2>
                  <p class="panel-desc mono" id="apiRespMeta">Selecciona un endpoint para ejecutar GET</p>
                </div>
                <button type="button" class="btn btn-sm" id="copyApiRespBtn" disabled>Copiar JSON</button>
              </div>
              <pre class="code-box" id="apiRespBody">{}</pre>
            </div>
          </div>

          <div class="divider"></div>
          <div class="panel-head" style="margin-bottom:10px">
            <div>
              <h3 class="panel-title">Consumo directo desde cualquier web (fetch)</h3>
              <p class="panel-desc">Funciona desde cualquier origen HTTPS, localhost, iframe o app móvil sin errores de CORS.</p>
            </div>
            <button type="button" class="btn btn-sm" id="copyFetchBtn">Copiar JS</button>
          </div>
          <pre class="code-box" id="fetchSnippet" style="max-height:160px"></pre>

          <div class="divider"></div>
          <div class="panel-head" style="margin-bottom:10px">
            <div>
              <h3 class="panel-title">Disparar scrape por cURL</h3>
              <p class="panel-desc">Ejemplo listo para automatización externa directa sin autenticación.</p>
            </div>
            <button type="button" class="btn btn-sm" id="copyCurlBtn">Copiar cURL</button>
          </div>
          <pre class="code-box" id="curlSnippet" style="max-height:140px"></pre>
        </div>
      </section>
    </main>
  </div>
</div>

<!-- MODAL INSPECTOR DE FICHA -->
<div class="modal-backdrop" id="detailModal" hidden role="dialog" aria-modal="true" aria-labelledby="modalTitle">
  <div class="modal-dialog">
    <div class="modal-head">
      <div style="min-width:0">
        <h2 class="panel-title" id="modalTitle" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Ficha</h2>
        <div class="meta-line" id="modalMeta"></div>
      </div>
      <div class="row">
        <div class="segmented" role="group" aria-label="Formato de vista">
          <button type="button" class="seg-btn" id="tabStructuredBtn" aria-pressed="true">Ficha</button>
          <button type="button" class="seg-btn" id="tabJsonBtn" aria-pressed="false">JSON</button>
        </div>
        <button type="button" class="btn btn-sm" id="closeModalBtn" aria-label="Cerrar ficha">Cerrar</button>
      </div>
    </div>
    <div class="modal-body" id="modalBody"></div>
  </div>
</div>
`;
