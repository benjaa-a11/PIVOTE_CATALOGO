/** Estructura HTML semántica del Catalog Studio y panel de administración de Pivote. */

export const ADMIN_BODY = `
<div class="app-shell">
  <aside class="sidebar" id="sidebar" aria-label="Navegación principal">
    <a class="brand" href="/">
      <span class="brand-mark" aria-hidden="true">P</span>
      <span>Pivote Studio</span>
    </a>

    <div>
      <div class="nav-group-label">Catálogo</div>
      <nav class="nav-list">
        <button type="button" class="nav-btn" data-view="overview" aria-current="page">
          <span>Resumen y Scrape</span>
        </button>
        <button type="button" class="nav-btn" data-view="explorer">
          <span>Gestor de Catálogo</span>
          <span class="nav-count" id="navTotalCount">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="editor">
          <span>Editor Studio</span>
        </button>
      </nav>
    </div>

    <div>
      <div class="nav-group-label">Sistema</div>
      <nav class="nav-list">
        <button type="button" class="nav-btn" data-view="artifacts">
          <span>Artefactos</span>
          <span class="nav-count" id="navFileCount">0</span>
        </button>
        <button type="button" class="nav-btn" data-view="api">
          <span>API y Consola</span>
        </button>
      </nav>
    </div>

    <div class="sidebar-footer">
      <span id="sidebarSchema">Esquema pivote-catalog/1.0.0</span>
      <span>D1 + KV 64-shard · CORS *</span>
    </div>
  </aside>

  <div class="main-col">
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" class="menu-toggle" id="menuToggle" aria-label="Abrir menú de navegación" aria-expanded="false">Menú</button>
        <div class="breadcrumb" aria-label="Ubicación actual">
          <span class="breadcrumb-root">Pivote</span>
          <span class="breadcrumb-root" aria-hidden="true">/</span>
          <span class="breadcrumb-current" id="breadcrumbTitle">Resumen y Scrape</span>
        </div>
      </div>
      <div class="topbar-right">
        <span class="topbar-meta">CMS abierto</span>
        <button type="button" class="btn btn-sm" id="themeToggleBtn" aria-label="Cambiar tema visual">Modo oscuro</button>
        <button type="button" class="btn btn-primary btn-sm" id="newTitleTopBtn">+ Nuevo título</button>
        <button type="button" class="btn btn-sm hide-mobile" id="refreshAllBtn">Actualizar</button>
      </div>
    </header>

    <main class="workspace">
      <!-- VISTA 1: RESUMEN Y SCRAPE -->
      <section class="view-panel" id="view-overview" aria-labelledby="heading-overview">
        <div class="page-head">
          <div>
            <h1 class="page-title" id="heading-overview">Centro de Catálogo</h1>
            <p class="page-sub">Agrega o edita películas y series directamente en D1/KV, o sincroniza lotes masivos desde tu PC con cero consumo de Cloudflare.</p>
          </div>
          <div class="row">
            <button type="button" class="btn btn-primary btn-sm" id="overviewNewMovieBtn">+ Nueva película</button>
            <button type="button" class="btn btn-sm" id="overviewNewSeriesBtn">+ Nueva serie</button>
            <button type="button" class="btn btn-sm" id="overviewImportVixBtn">Importar desde ViX</button>
            <button type="button" class="btn btn-sm" id="overviewOpenExplorerBtn">Abrir catálogo</button>
          </div>
        </div>

        <div class="meta-line" id="catalogMetaLine" style="margin-top:-12px">
          <span>Sin catálogo publicado</span>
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
            <span class="kpi-note" id="kpiSeriesNote">Temporadas y episodios</span>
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
              <p class="panel-desc">Extrae el catálogo completo desde tu PC o GitHub Actions a máxima velocidad sin gastar cuota de Workers, y publica directo a los 64 shards KV o importa <code class="inline-code">out/catalog.json</code> aquí.</p>
            </div>
            <div class="row">
              <button type="button" class="btn btn-sm" id="copyLocalCliBtn">Copiar comando</button>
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

              <div class="field-group" style="width:220px">
                <label class="field-label" for="pageLimit">Alcance de páginas</label>
                <select class="select" id="pageLimit">
                  <option value="0">Catálogo completo</option>
                  <option value="1">1 página por sección (prueba)</option>
                  <option value="2">2 páginas por sección</option>
                  <option value="5">5 páginas por sección</option>
                  <option value="10">10 páginas por sección</option>
                </select>
              </div>

              <div class="field-group" style="width:185px">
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

      <!-- VISTA 2: GESTOR / EXPLORADOR DE CATÁLOGO -->
      <section class="view-panel" id="view-explorer" aria-labelledby="heading-explorer" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title" id="heading-explorer">Gestor de Catálogo</h1>
            <p class="page-sub">Busca, filtra por género o año, inspecciona servidores, edita fichas existentes, duplica o elimina en lote.</p>
          </div>
          <div class="row">
            <span class="meta-line" id="explorerCountLine" style="margin-right:4px">0 resultados</span>
            <button type="button" class="btn btn-sm" id="explorerImportVixBtn">Importar ViX</button>
            <button type="button" class="btn btn-primary btn-sm" id="explorerNewMovieBtn">+ Película</button>
            <button type="button" class="btn btn-sm" id="explorerNewSeriesBtn">+ Serie</button>
          </div>
        </div>

        <div class="panel">
          <div class="row-end" style="margin-bottom:16px">
            <div class="field-group" style="flex:1 1 170px">
              <label class="field-label" for="searchInput">Buscar título o slug</label>
              <input class="input" id="searchInput" type="search" placeholder="Ej. Inception, Rosa, accion…">
            </div>

            <div class="field-group">
              <span class="field-label">Tipo</span>
              <div class="segmented" role="group" aria-label="Filtrar por tipo">
                <button type="button" class="seg-btn" data-type-filter="" aria-pressed="true">Todos</button>
                <button type="button" class="seg-btn" data-type-filter="movie" aria-pressed="false">Películas</button>
                <button type="button" class="seg-btn" data-type-filter="series" aria-pressed="false">Series</button>
              </div>
            </div>

            <div class="field-group" style="width:124px">
              <label class="field-label" for="sourceFilter">Fuente</label>
              <select class="select" id="sourceFilter">
                <option value="">Todas</option>
                <option value="pelisplushd">Pelisplushd</option>
                <option value="vix">ViX</option>
                <option value="manual">Manual</option>
              </select>
            </div>

            <div class="field-group" style="width:146px">
              <label class="field-label" for="genreFilter">Género</label>
              <select class="select" id="genreFilter">
                <option value="">Todos</option>
              </select>
            </div>

            <div class="field-group" style="width:78px">
              <label class="field-label" for="yearFilter">Año</label>
              <input class="input mono" id="yearFilter" type="text" inputmode="numeric" maxlength="4" placeholder="2026">
            </div>

            <div class="field-group" style="width:134px">
              <label class="field-label" for="sortSelect">Orden</label>
              <select class="select" id="sortSelect">
                <option value="">Título (A–Z)</option>
                <option value="rating">Mejor rating</option>
                <option value="year">Más recientes</option>
              </select>
            </div>

            <div class="field-group">
              <span class="field-label">Vista</span>
              <div class="segmented" role="group" aria-label="Modo de vista">
                <button type="button" class="seg-btn" data-view-mode="table" aria-pressed="true">Tabla</button>
                <button type="button" class="seg-btn" data-view-mode="grid" aria-pressed="false">Tarjetas</button>
              </div>
            </div>
          </div>

          <div class="bulk-bar" id="bulkBar" hidden>
            <span class="bulk-count" id="bulkCountLabel">0 seleccionados</span>
            <div class="row">
              <button type="button" class="btn btn-xs" id="bulkSelectPageBtn">Seleccionar página</button>
              <button type="button" class="btn btn-xs" id="bulkExportBtn">Exportar JSON</button>
              <button type="button" class="btn btn-danger-solid btn-xs" id="bulkDeleteBtn">Eliminar seleccionados</button>
              <button type="button" class="btn btn-xs" id="bulkClearBtn">Limpiar</button>
            </div>
          </div>

          <div id="explorerEmpty" class="empty-state" hidden>
            <p class="empty-title" id="explorerEmptyTitle">No se encontraron títulos</p>
            <p style="margin:0;font-size:13px" id="explorerEmptyDesc">Ajusta los filtros de búsqueda o crea un nuevo título directamente en Editor Studio.</p>
            <div class="row" style="margin-top:6px">
              <button type="button" class="btn btn-sm" id="clearFiltersBtn">Limpiar filtros</button>
              <button type="button" class="btn btn-primary btn-sm" id="emptyCreateBtn">+ Crear título</button>
            </div>
          </div>

          <div class="table-wrap" id="explorerTableWrap">
            <table>
              <thead>
                <tr>
                  <th class="col-check"><input type="checkbox" class="row-check" id="selectAllPage" aria-label="Seleccionar toda la página"></th>
                  <th>Título</th>
                  <th>Tipo</th>
                  <th class="hide-mobile">Géneros</th>
                  <th class="col-num">Año</th>
                  <th class="col-num">Rating</th>
                  <th class="col-actions">Acciones</th>
                </tr>
              </thead>
              <tbody id="explorerTableBody"></tbody>
            </table>
          </div>

          <div class="catalog-grid" id="explorerGrid" hidden></div>

          <div class="pagination" id="explorerPagination">
            <span id="pageInfo" class="tabular">Mostrando 0 de 0</span>
            <div class="row">
              <button type="button" class="btn btn-sm" id="prevPageBtn" disabled>Anterior</button>
              <button type="button" class="btn btn-sm" id="nextPageBtn" disabled>Siguiente</button>
            </div>
          </div>
        </div>
      </section>

      <!-- VISTA 3: EDITOR STUDIO (CREAR / EDITAR PELÍCULAS Y SERIES) -->
      <section class="view-panel" id="view-editor" aria-labelledby="edHeading" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title" id="edHeading">Nuevo título</h1>
            <p class="page-sub" id="edSub">Crea una película o serie completa con metadatos, temporadas, episodios y servidores reales (sincronización directa D1 + KV).</p>
          </div>
          <div class="row">
            <button type="button" class="btn btn-sm" id="edCancelBtn">Volver</button>
            <button type="button" class="btn btn-danger btn-sm" id="edDeleteBtn" hidden>Eliminar</button>
            <button type="button" class="btn btn-sm" id="edSaveNewBtn">Guardar y crear otro</button>
            <button type="button" class="btn btn-primary btn-sm" id="edSaveBtn">Guardar cambios</button>
          </div>
        </div>

        <p id="edNotice" class="notice" role="alert" hidden></p>

        <div class="studio-grid">
          <div class="studio-main">
            <div class="row-between">
              <div class="segmented" role="tablist" aria-label="Secciones del editor">
                <button type="button" class="seg-btn" data-ed-tab="general" aria-pressed="true">Información general</button>
                <button type="button" class="seg-btn" data-ed-tab="media" aria-pressed="false" id="edMediaTabBtn">Servidores (0)</button>
                <button type="button" class="seg-btn" data-ed-tab="json" aria-pressed="false">JSON en vivo</button>
              </div>
              <span class="field-hint hide-mobile">Atajo: <span class="mono">Ctrl + S</span> para guardar</span>
            </div>

            <!-- TAB 1: INFORMACIÓN GENERAL -->
            <div class="panel" id="edTabGeneral">
              <div class="form-grid-2" style="margin-bottom:16px">
                <div class="field-group">
                  <span class="field-label">Tipo de contenido</span>
                  <div class="segmented" role="group" aria-label="Tipo de contenido">
                    <button type="button" class="seg-btn" data-ed-type="movie" aria-pressed="true">Película</button>
                    <button type="button" class="seg-btn" data-ed-type="series" aria-pressed="false">Serie</button>
                  </div>
                </div>
                <div class="field-group">
                  <label class="field-label" for="edSlug">
                    <span>Slug URL</span>
                    <label class="check-inline" style="font-size:12px;font-weight:500">
                      <input type="checkbox" id="edSlugAuto" checked>
                      <span>Auto-generar</span>
                    </label>
                  </label>
                  <input class="input mono" id="edSlug" type="text" placeholder="mi-pelicula-2026" autocomplete="off">
                </div>
              </div>

              <div class="form-grid-2" style="margin-bottom:14px">
                <div class="field-group">
                  <label class="field-label" for="edTitle">Título principal *</label>
                  <input class="input" id="edTitle" type="text" placeholder="Ej. Interstellar" required>
                </div>
                <div class="field-group">
                  <label class="field-label" for="edOriginalTitle">Título original</label>
                  <input class="input" id="edOriginalTitle" type="text" placeholder="Opcional (en idioma original)">
                </div>
              </div>

              <div class="form-grid-4" style="margin-bottom:14px">
                <div class="field-group">
                  <label class="field-label" for="edYear">Año</label>
                  <input class="input mono" id="edYear" type="number" min="1880" max="2100" placeholder="2026">
                </div>
                <div class="field-group">
                  <label class="field-label" for="edRating">Rating (0–10)</label>
                  <input class="input mono" id="edRating" type="number" min="0" max="10" step="0.1" placeholder="8.4">
                </div>
                <div class="field-group">
                  <label class="field-label" for="edDuration">Duración (min)</label>
                  <input class="input mono" id="edDuration" type="number" min="1" max="999" placeholder="120">
                </div>
                <div class="field-group">
                  <label class="field-label" for="edImdbId">IMDb ID</label>
                  <input class="input mono" id="edImdbId" type="text" placeholder="tt0816692">
                </div>
              </div>

              <div class="field-group" style="margin-bottom:14px">
                <label class="field-label" for="edGenres">Géneros (separados por coma)</label>
                <input class="input" id="edGenres" type="text" placeholder="Acción, Ciencia ficción, Drama">
                <div class="genre-picks" id="edGenrePicks" aria-label="Agregar géneros frecuentes">
                  <button type="button" class="genre-pick-btn" data-add-genre="Acción">+ Acción</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Aventura">+ Aventura</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Ciencia ficción">+ Ciencia ficción</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Comedia">+ Comedia</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Crimen">+ Crimen</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Drama">+ Drama</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Fantasía">+ Fantasía</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Misterio">+ Misterio</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Romance">+ Romance</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Suspenso">+ Suspenso</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Terror">+ Terror</button>
                  <button type="button" class="genre-pick-btn" data-add-genre="Animación">+ Animación</button>
                </div>
              </div>

              <div class="field-group" style="margin-bottom:14px">
                <label class="field-label" for="edSynopsis">Sinopsis</label>
                <textarea class="textarea" id="edSynopsis" rows="4" placeholder="Descripción clara de la historia o premisa…"></textarea>
              </div>

              <div class="form-grid-2" style="margin-bottom:14px">
                <div class="field-group">
                  <label class="field-label" for="edCountries">Países (coma)</label>
                  <input class="input" id="edCountries" type="text" placeholder="Estados Unidos, México">
                </div>
                <div class="field-group">
                  <label class="field-label" for="edStudios">Estudios / Productoras (coma)</label>
                  <input class="input" id="edStudios" type="text" placeholder="Warner Bros., HBO">
                </div>
              </div>

              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label" for="edCast">Reparto principal (coma)</label>
                  <input class="input" id="edCast" type="text" placeholder="Actor 1, Actor 2, Actor 3">
                </div>
                <div class="field-group">
                  <label class="field-label" for="edTrailer">Tráiler YouTube (ID o URL)</label>
                  <input class="input" id="edTrailer" type="text" placeholder="https://www.youtube.com/watch?v=…">
                </div>
              </div>
            </div>

            <!-- TAB 2: SERVIDORES (PELÍCULA) O TEMPORADAS/EPISODIOS (SERIE) -->
            <div class="panel" id="edTabMedia" hidden>
              <!-- Sección Película -->
              <div id="edMovieSection">
                <div class="tool-box" style="margin-bottom:16px">
                  <div>
                    <p class="tool-box-title">Descifrador automático de embed69.org / uqlink</p>
                    <p class="tool-box-desc">Pega un enlace de <code class="inline-code">embed69.org/f/...</code> y extraeremos todos los servidores reales (Streamwish, Filemoon, Vidhide, VoE, etc.) automáticamente.</p>
                  </div>
                  <div class="row">
                    <input class="input input-sm" id="edMovieEmbedUrl" type="url" style="flex:1 1 260px" placeholder="https://embed69.org/f/tt0816692/">
                    <button type="button" class="btn btn-primary btn-sm" id="edMovieEmbedBtn">Descifrar y agregar</button>
                  </div>
                </div>

                <div class="panel-head" style="margin-bottom:12px">
                  <div>
                    <h2 class="panel-title" id="edMovieServersTitle">Servidores de la película (0)</h2>
                    <p class="panel-desc">Solo se guardan enlaces reales directos (los wrappers embed69 se descifran arriba).</p>
                  </div>
                  <div class="row">
                    <button type="button" class="btn btn-sm" id="edMovieBulkToggleBtn">Pegado masivo</button>
                    <button type="button" class="btn btn-primary btn-sm" id="edAddMovieServerBtn">+ Agregar servidor</button>
                  </div>
                </div>

                <div class="tool-box" id="edMovieBulkBox" style="margin-bottom:14px" hidden>
                  <p class="tool-box-title">Pegar múltiples URLs (una por línea)</p>
                  <textarea class="textarea mono" id="edMovieBulkText" rows="4" placeholder="https://vidhidevip.com/v/abc123&#10;https://filemoon.sx/e/xyz789"></textarea>
                  <div class="row">
                    <select class="select select-sm" id="edMovieBulkLang" style="width:120px">
                      <option value="LAT">LAT</option>
                      <option value="ESP">ESP</option>
                      <option value="SUB">SUB</option>
                      <option value="VOSE">VOSE</option>
                      <option value="ENG">ENG</option>
                    </select>
                    <select class="select select-sm" id="edMovieBulkKind" style="width:130px">
                      <option value="stream">Stream</option>
                      <option value="download">Descarga</option>
                    </select>
                    <button type="button" class="btn btn-primary btn-sm" id="edMovieBulkApplyBtn">Importar líneas</button>
                  </div>
                </div>

                <div class="server-editor-list" id="edMovieServersList"></div>
              </div>

              <!-- Sección Serie -->
              <div id="edSeriesSection" hidden>
                <div class="panel-head" style="margin-bottom:12px">
                  <div>
                    <h2 class="panel-title" id="edSeriesTitle">Temporadas y Episodios</h2>
                    <p class="panel-desc" id="edSeriesSub">Gestiona temporadas, episodios y servidores reales por capítulo (incluye descifrado embed69 por episodio).</p>
                  </div>
                  <div class="row">
                    <button type="button" class="btn btn-sm" id="edBatchEpToggleBtn">Generar lote</button>
                    <button type="button" class="btn btn-primary btn-sm" id="edAddSeasonBtn">+ Nueva temporada</button>
                  </div>
                </div>

                <div class="tool-box" id="edBatchEpBox" style="margin-bottom:16px" hidden>
                  <p class="tool-box-title">Generador rápido de episodios en lote</p>
                  <div class="form-grid-4">
                    <div class="field-group">
                      <label class="field-label" for="edBatchSeason">Temporada #</label>
                      <input class="input input-sm mono" id="edBatchSeason" type="number" min="1" value="1">
                    </div>
                    <div class="field-group">
                      <label class="field-label" for="edBatchFrom">Desde Ep.</label>
                      <input class="input input-sm mono" id="edBatchFrom" type="number" min="1" value="1">
                    </div>
                    <div class="field-group">
                      <label class="field-label" for="edBatchTo">Hasta Ep.</label>
                      <input class="input input-sm mono" id="edBatchTo" type="number" min="1" value="10">
                    </div>
                    <div class="field-group">
                      <label class="field-label" for="edBatchDuration">Duración (min)</label>
                      <input class="input input-sm mono" id="edBatchDuration" type="number" min="1" placeholder="45">
                    </div>
                  </div>
                  <div class="row" style="justify-content:flex-end">
                    <button type="button" class="btn btn-primary btn-sm" id="edBatchApplyBtn">Crear episodios</button>
                  </div>
                </div>

                <div class="season-editor-list" id="edSeasonsList"></div>
              </div>
            </div>

            <!-- TAB 3: JSON EN VIVO -->
            <div class="panel" id="edTabJson" hidden>
              <div class="panel-head" style="margin-bottom:12px">
                <div>
                  <h2 class="panel-title">Inspector y editor JSON directo</h2>
                  <p class="panel-desc">Edita o pega una ficha JSON completa y aplícala al formulario en un clic.</p>
                </div>
                <div class="row">
                  <button type="button" class="btn btn-sm" id="edCopyJsonBtn">Copiar JSON</button>
                  <button type="button" class="btn btn-primary btn-sm" id="edApplyJsonBtn">Aplicar al formulario</button>
                </div>
              </div>
              <textarea class="code-editor" id="edJsonTextarea" spellcheck="false"></textarea>
            </div>
          </div>

          <!-- SIDEBAR STICKY DEL EDITOR -->
          <aside class="studio-sidebar" aria-label="Vista previa y herramientas rápidas">
            <div class="panel panel-compact">
              <div class="preview-frame" id="edPreviewFrame"></div>
              <div style="margin-top:12px">
                <div style="font-size:16px;font-weight:700;color:var(--ink);line-height:1.3" id="edPreviewTitle">Sin título</div>
                <div class="meta-line" style="margin-top:4px" id="edPreviewMeta">Película · Sin año</div>
                <div style="margin-top:6px;font-size:12px;color:var(--ink-secondary)" id="edPreviewGenres">Sin géneros</div>
              </div>
              <div class="preview-stats" style="margin-top:12px">
                <div class="preview-stat">
                  <span class="preview-stat-val" id="edStatRating">—</span>
                  <span class="preview-stat-lbl">Rating</span>
                </div>
                <div class="preview-stat">
                  <span class="preview-stat-val" id="edStatMediaA">0</span>
                  <span class="preview-stat-lbl" id="edStatMediaALbl">Servidores</span>
                </div>
                <div class="preview-stat">
                  <span class="preview-stat-val" id="edStatMediaB">—</span>
                  <span class="preview-stat-lbl" id="edStatMediaBLbl">Duración</span>
                </div>
              </div>
            </div>

            <div class="panel panel-compact">
              <p class="tool-box-title" style="margin-bottom:4px">Auto-completar desde URL</p>
              <p class="tool-box-desc" style="margin-bottom:10px">Pega una URL de <strong>ViX</strong> o <strong>Pelisplushd</strong> para traer portada, sinopsis, temporadas, episodios y servidores reales.</p>
              <div class="field-group" style="gap:8px">
                <input class="input input-sm" id="edImportUrlInput" type="url" placeholder="https://vix.com/es-es/detail/series-502">
                <button type="button" class="btn btn-primary btn-sm" id="edImportUrlBtn" style="width:100%">Importar metadatos</button>
                <button type="button" class="btn btn-sm" id="edOpenVixModalBtn" style="width:100%">Explorar catálogo ViX</button>
              </div>
            </div>

            <div class="panel panel-compact">
              <p class="tool-box-title" style="margin-bottom:10px">Imágenes y enlace origen</p>
              <div class="field-group" style="margin-bottom:10px">
                <label class="field-label" for="edPoster">URL de Portada (2:3)</label>
                <input class="input input-sm" id="edPoster" type="url" placeholder="https://image.tmdb.org/t/p/w500/…">
              </div>
              <div class="field-group" style="margin-bottom:10px">
                <label class="field-label" for="edHero">URL de Fondo / Backdrop</label>
                <input class="input input-sm" id="edHero" type="url" placeholder="Opcional (usa portada por defecto)">
              </div>
              <div class="field-group">
                <label class="field-label" for="edUrl">URL de referencia</label>
                <input class="input input-sm" id="edUrl" type="url" placeholder="Se genera automáticamente">
              </div>
            </div>
          </aside>
        </div>
      </section>

      <!-- VISTA 4: ARTEFACTOS Y COBERTURA -->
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

      <!-- VISTA 5: API Y REFERENCIA -->
      <section class="view-panel" id="view-api" aria-labelledby="heading-api" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title" id="heading-api">API y consola de pruebas</h1>
            <p class="page-sub">API REST completa (Lectura + CRUD + Descifrador) con CORS abierto (<code class="inline-code">*</code>) y cabeceras <code class="inline-code">ETag</code> / <code class="inline-code">X-Cache</code>.</p>
          </div>
          <div class="meta-line">
            <span>CORS *</span>
            <span aria-hidden="true">·</span>
            <span>CRUD instantáneo</span>
            <span aria-hidden="true">·</span>
            <span>64 shards KV</span>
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
              <h3 class="panel-title">Consumo directo y CRUD desde cualquier web (fetch)</h3>
              <p class="panel-desc">Funciona desde cualquier origen HTTPS, localhost, iframe o app móvil sin errores de CORS.</p>
            </div>
            <button type="button" class="btn btn-sm" id="copyFetchBtn">Copiar JS</button>
          </div>
          <pre class="code-box" id="fetchSnippet" style="max-height:185px"></pre>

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
      <div style="min-width:0;flex:1 1 200px">
        <h2 class="panel-title" id="modalTitle" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Ficha</h2>
        <div class="meta-line" id="modalMeta"></div>
      </div>
      <div class="row">
        <button type="button" class="btn btn-primary btn-sm" id="modalEditBtn">Editar ficha</button>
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

<!-- MODAL EXPLORADOR E IMPORTADOR VIX -->
<div class="modal-backdrop" id="vixModal" hidden role="dialog" aria-modal="true" aria-labelledby="vixModalTitle">
  <div class="modal-dialog vix-dialog">
    <div class="modal-head">
      <div style="min-width:0;flex:1 1 220px">
        <h2 class="panel-title" id="vixModalTitle">Explorador e Importador ViX</h2>
        <div class="meta-line">
          <span>vix.com</span>
          <span aria-hidden="true">·</span>
          <span>Películas, series, novelas, temporadas y episodios</span>
        </div>
      </div>
      <button type="button" class="btn btn-sm" id="closeVixModalBtn" aria-label="Cerrar importador ViX">Cerrar</button>
    </div>
    <div class="modal-body">
      <div class="tool-box">
        <div>
          <p class="tool-box-title">Importación directa por URL de ViX</p>
          <p class="tool-box-desc">Pega cualquier ficha o episodio de <code class="inline-code">vix.com/es-es/detail/…</code> o <code class="inline-code">vix.com/es-es/video/…</code> para extraer todos sus datos al instante.</p>
        </div>
        <div class="row">
          <input class="input input-sm" id="vixDirectUrlInput" type="url" style="flex:1 1 280px" placeholder="https://vix.com/es-es/detail/series-502">
          <button type="button" class="btn btn-sm" id="vixDirectEditBtn">Abrir en editor</button>
          <button type="button" class="btn btn-primary btn-sm" id="vixDirectSaveBtn">Importar al catálogo</button>
        </div>
      </div>

      <div class="vix-controls">
        <div class="row" style="flex:1 1 260px">
          <input class="input input-sm" id="vixSearchInput" type="search" style="flex:1 1 200px" placeholder="Buscar película, serie o novela en ViX…">
          <button type="button" class="btn btn-primary btn-sm" id="vixSearchBtn">Buscar</button>
        </div>
        <div class="segmented" role="group" aria-label="Filtrar tipo en ViX">
          <button type="button" class="seg-btn" data-vix-type="" aria-pressed="true">Todos</button>
          <button type="button" class="seg-btn" data-vix-type="movie" aria-pressed="false">Películas</button>
          <button type="button" class="seg-btn" data-vix-type="series" aria-pressed="false">Series</button>
        </div>
      </div>

      <div class="row-between">
        <div class="vix-hub-bar" role="group" aria-label="Secciones de ViX">
          <button type="button" class="genre-pick-btn is-active" data-vix-hub="/ondemand">Destacados</button>
          <button type="button" class="genre-pick-btn" data-vix-hub="/ondemand/peliculas">Películas</button>
          <button type="button" class="genre-pick-btn" data-vix-hub="/ondemand/series">Series</button>
          <button type="button" class="genre-pick-btn" data-vix-hub="/ondemand/novelas">Novelas</button>
          <button type="button" class="genre-pick-btn" data-vix-hub="/ondemand/comedia">Comedia</button>
        </div>
        <span class="meta-line tabular" id="vixResultsMeta">Listo para explorar ViX</span>
      </div>

      <p id="vixNotice" class="notice" role="alert" hidden></p>
      <div class="vix-results-grid" id="vixResultsGrid"></div>
    </div>
  </div>
</div>

<!-- MODAL CONFIRMACIÓN ACCESIBLE -->
<div class="modal-backdrop" id="confirmModal" hidden role="alertdialog" aria-modal="true" aria-labelledby="confirmTitle" aria-describedby="confirmDesc">
  <div class="modal-dialog confirm-dialog">
    <div class="modal-head">
      <h2 class="panel-title" id="confirmTitle">Confirmar acción</h2>
    </div>
    <div class="modal-body">
      <p style="margin:0;color:var(--ink-secondary)" id="confirmDesc"></p>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn btn-sm" id="confirmCancelBtn">Cancelar</button>
      <button type="button" class="btn btn-danger-solid btn-sm" id="confirmOkBtn">Eliminar</button>
    </div>
  </div>
</div>

<!-- TOAST NOTIFICATIONS -->
<div class="toast-stack" id="toastStack" aria-live="polite" aria-atomic="true"></div>
`;
