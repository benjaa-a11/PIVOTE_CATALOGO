/** Lógica cliente del Catalog Studio y panel de administración (sin dependencias externas, XSS-safe). */

export const ADMIN_SCRIPT = `
(function() {
  var VIEW_TITLES = {
    overview: 'Resumen y Scrape',
    explorer: 'Gestor de Catálogo',
    editor: 'Editor Studio',
    artifacts: 'Artefactos y cobertura',
    api: 'API y Consola'
  };

  var PHASE_LABELS = {
    discover: 'Descubrir',
    enrichTitles: 'Fichas',
    enrichEpisodes: 'Episodios',
    assemble: 'Ensamblar',
    done: 'Completado',
    cancelled: 'Cancelado',
    error: 'Error'
  };

  var STATUS_LABELS = {
    running: 'En ejecución',
    complete: 'Completado',
    cancelled: 'Cancelado',
    error: 'Error',
    idle: 'Inactivo'
  };

  var PUBLIC_ENDPOINTS = [
    { path: '/health', desc: 'Información del servicio, CORS (*) y endpoints' },
    { path: '/api/status', desc: 'Estado del worker, último run y meta' },
    { path: '/api/meta', desc: 'Conteos y cobertura del catálogo' },
    { path: '/api/genres', desc: 'Lista de géneros disponibles con conteos' },
    { path: '/api/search?q=&limit=10', desc: 'Búsqueda paginada por título, género, fuente, año o tipo' },
    { path: '/api/search?source=vix&limit=10', desc: 'Filtrar títulos importados desde ViX' },
    { path: '/api/tools/vix/search?q=rosa&limit=10', desc: 'Búsqueda en vivo en el catálogo de ViX' },
    { path: '/api/tools/vix/browse?hub=/ondemand/peliculas&limit=12', desc: 'Explorar secciones públicas de ViX' },
    { path: '/api/index', desc: 'Índice ligero completo' },
    { path: '/api/catalog', desc: 'Catálogo completo (películas y series)' },
    { path: '/api/catalog/movies', desc: 'Películas con servidores reales resueltos' },
    { path: '/api/catalog/series', desc: 'Series con temporadas y episodios' },
    { path: '/api/file/manifest.json', desc: 'Manifiesto con tamaños y SHA-256' }
  ];

  var MODE_HINTS = {
    fast: 'fast extrae fichas al máximo y descifra servidores reales al instante al consultar cada título o episodio.',
    lite: 'lite extrae fichas y descifra servidores reales de todas las películas (episodios bajo demanda con caché en D1).',
    full: 'full extrae fichas, todos los episodios y descifra todos los servidores reales de películas y series.'
  };

  var savedViewMode = 'table';
  try {
    var svm = localStorage.getItem('pivote_view_mode');
    if (svm === 'grid' || svm === 'table') savedViewMode = svm;
  } catch (_) {}

  var state = {
    view: 'overview',
    mode: 'fast',
    jobId: null,
    activeJob: null,
    jobs: [],
    statusData: null,
    genres: [],
    explorer: {
      q: '',
      type: '',
      source: '',
      genre: '',
      year: '',
      sort: '',
      viewMode: savedViewMode,
      offset: 0,
      limit: 24,
      total: 0,
      items: [],
      selected: {}
    },
    vix: {
      mode: 'browse',
      hub: '/ondemand',
      q: '',
      type: '',
      loading: false,
      loadedOnce: false,
      items: [],
      imported: {}
    },
    editor: {
      mode: 'create',
      targetType: null,
      targetSlug: null,
      tab: 'general',
      slugAuto: true,
      openEpisodeKey: '',
      openSeasons: { 0: true },
      saving: false,
      draft: null
    },
    detail: {
      data: null,
      tab: 'structured',
      langFilter: '',
      kindFilter: '',
      openEpisodes: {},
      loadingEpisodes: {}
    },
    lastApiJson: '',
    drivingJobId: null,
    driver: {
      runId: 0,
      targetLanes: 4,
      activeLanes: 1,
      inFlight: 0,
      startedAt: 0,
      skippedTotal: 0,
      throttled: false
    }
  };

  var searchTimer = null;
  var confirmResolver = null;

  function el(id) { return document.getElementById(id); }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(n) {
    return typeof n === 'number' && isFinite(n) ? n.toLocaleString('es-ES') : '0';
  }

  function fmtBytes(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes)) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return iso;
      return d.toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });
    } catch (_) {
      return iso;
    }
  }

  function slugify(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\\u0300-\\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 96);
  }

  function hostToServerName(url) {
    try {
      var h = new URL(url).hostname.replace(/^www\\./i, '');
      var part = h.split('.')[0] || h;
      return part.charAt(0).toUpperCase() + part.slice(1);
    } catch (_) {
      return 'Servidor';
    }
  }

  function sourceLabel(src) {
    if (src === 'vix') return 'ViX';
    if (src === 'manual') return 'Manual';
    if (src === 'pelisplushd') return 'Pelisplushd';
    return '';
  }

  function formatSeasonHeading(s) {
    var base = 'Temporada ' + s.number;
    if (!s.title) return base;
    var clean = String(s.title).trim();
    if (!clean || clean.toLowerCase() === base.toLowerCase()) return base;
    if (/^temporada\\s+/i.test(clean)) return clean;
    return base + ' · ' + clean;
  }

  function showToast(text, kind) {
    var stack = el('toastStack');
    if (!stack || !text) return;
    while (stack.children.length >= 2) {
      stack.removeChild(stack.firstChild);
    }
    var node = document.createElement('div');
    node.className = 'toast' + (kind === 'ok' ? ' toast-ok' : kind === 'error' ? ' toast-error' : kind === 'warn' ? ' toast-warn' : '');
    node.innerHTML = '<span>' + esc(text) + '</span>';
    stack.appendChild(node);
    setTimeout(function() {
      if (node.parentNode) node.parentNode.removeChild(node);
    }, 3200);
  }

  function askConfirm(title, desc, okLabel) {
    return new Promise(function(resolve) {
      confirmResolver = resolve;
      el('confirmTitle').textContent = title || 'Confirmar acción';
      el('confirmDesc').textContent = desc || '';
      el('confirmOkBtn').textContent = okLabel || 'Confirmar';
      el('confirmModal').hidden = false;
      el('confirmOkBtn').focus();
    });
  }

  function closeConfirm(result) {
    el('confirmModal').hidden = true;
    var fn = confirmResolver;
    confirmResolver = null;
    if (fn) fn(Boolean(result));
  }

  el('confirmCancelBtn').addEventListener('click', function() { closeConfirm(false); });
  el('confirmOkBtn').addEventListener('click', function() { closeConfirm(true); });
  el('confirmModal').addEventListener('click', function(e) {
    if (e.target === this) closeConfirm(false);
  });

  function showMsg(text, kind) {
    var box = el('msg');
    if (!box) return;
    if (!text) {
      box.hidden = true;
      box.textContent = '';
      box.className = 'notice';
      return;
    }
    box.hidden = false;
    box.textContent = text;
    box.className = 'notice' + (kind === 'error' ? ' notice-error' : kind === 'ok' ? ' notice-ok' : kind === 'warn' ? ' notice-warn' : '');
  }

  function showEditorNotice(text, kind) {
    var box = el('edNotice');
    if (!box) return;
    if (!text) {
      box.hidden = true;
      box.textContent = '';
      box.className = 'notice';
      return;
    }
    box.hidden = false;
    box.textContent = text;
    box.className = 'notice' + (kind === 'error' ? ' notice-error' : kind === 'ok' ? ' notice-ok' : kind === 'warn' ? ' notice-warn' : '');
  }

  function api(path, opts) {
    var headers = { 'Accept': 'application/json' };
    if (opts && opts.body) headers['Content-Type'] = 'application/json';
    opts = opts || {};
    var merged = {};
    for (var k in (opts.headers || {})) merged[k] = opts.headers[k];
    for (var k2 in headers) merged[k2] = headers[k2];
    return fetch(path, Object.assign({}, opts, { headers: merged }));
  }

  function parseJsonResponse(r) {
    return r.text().then(function(txt) {
      var parsed = null;
      try { parsed = txt ? JSON.parse(txt) : null; } catch (_) {}
      if (!r.ok) {
        var msg = (parsed && parsed.error) ? parsed.error : ('HTTP ' + r.status);
        var err = new Error(msg);
        err.status = r.status;
        throw err;
      }
      if (!parsed || typeof parsed !== 'object') {
        var parseErr = new Error('Respuesta no JSON (HTTP ' + r.status + ')');
        parseErr.status = r.status || 503;
        throw parseErr;
      }
      return parsed;
    });
  }

  function copyText(text, btn) {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(function() {
      showToast('Copiado al portapapeles', 'ok');
      if (!btn) return;
      var orig = btn.textContent;
      btn.textContent = 'Copiado';
      setTimeout(function() { btn.textContent = orig; }, 1400);
    }).catch(function() {});
  }

  function downloadJsonFile(filename, data) {
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
  }

  /* ---- Tema Claro / Oscuro ---- */
  function syncThemeButton() {
    var isDark = document.documentElement.classList.contains('dark');
    var btn = el('themeToggleBtn');
    if (btn) btn.textContent = isDark ? 'Modo claro' : 'Modo oscuro';
  }

  function toggleTheme() {
    var nextDark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', nextDark);
    try { localStorage.setItem('pivote_theme', nextDark ? 'dark' : 'light'); } catch (_) {}
    syncThemeButton();
  }

  el('themeToggleBtn').addEventListener('click', toggleTheme);
  syncThemeButton();

  /* ---- Navegación ---- */
  function setView(viewName) {
    if (!VIEW_TITLES[viewName]) return;
    state.view = viewName;
    el('breadcrumbTitle').textContent = VIEW_TITLES[viewName];

    var navBtns = document.querySelectorAll('.nav-btn[data-view]');
    for (var i = 0; i < navBtns.length; i++) {
      var btn = navBtns[i];
      if (btn.getAttribute('data-view') === viewName) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    }

    var panels = document.querySelectorAll('.view-panel');
    for (var j = 0; j < panels.length; j++) {
      panels[j].hidden = panels[j].id !== ('view-' + viewName);
    }

    el('sidebar').classList.remove('is-open');
    el('menuToggle').setAttribute('aria-expanded', 'false');

    if (viewName === 'explorer') {
      loadGenres();
      loadExplorer();
    }
    if (viewName === 'editor' && !state.editor.draft) {
      openEditorCreate('movie');
    }
    if (viewName === 'artifacts') renderArtifacts();
  }

  var navBtns = document.querySelectorAll('.nav-btn[data-view]');
  for (var i = 0; i < navBtns.length; i++) {
    navBtns[i].addEventListener('click', function() {
      var target = this.getAttribute('data-view');
      if (target === 'editor' && !state.editor.draft) {
        openEditorCreate('movie');
        return;
      }
      setView(target);
    });
  }

  el('menuToggle').addEventListener('click', function() {
    var sidebar = el('sidebar');
    var open = sidebar.classList.toggle('is-open');
    this.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  el('newTitleTopBtn').addEventListener('click', function() { openEditorCreate('movie'); });
  el('overviewNewMovieBtn').addEventListener('click', function() { openEditorCreate('movie'); });
  el('overviewNewSeriesBtn').addEventListener('click', function() { openEditorCreate('series'); });
  el('overviewImportVixBtn').addEventListener('click', function() { openVixModal(); });
  el('overviewOpenExplorerBtn').addEventListener('click', function() { setView('explorer'); });
  el('explorerImportVixBtn').addEventListener('click', function() { openVixModal(); });
  el('explorerNewMovieBtn').addEventListener('click', function() { openEditorCreate('movie'); });
  el('explorerNewSeriesBtn').addEventListener('click', function() { openEditorCreate('series'); });
  el('edOpenVixModalBtn').addEventListener('click', function() { openVixModal(); });
  el('emptyCreateBtn').addEventListener('click', function() { openEditorCreate(state.explorer.type === 'series' ? 'series' : 'movie'); });

  /* ---- Estado global /status y /genres ---- */
  function loadGenres() {
    return api('/api/genres', { method: 'GET' })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(data) {
        if (!data || !Array.isArray(data.genres)) return;
        state.genres = data.genres;
        var sel = el('genreFilter');
        if (!sel) return;
        var current = state.explorer.genre;
        sel.innerHTML = '<option value="">Todos los géneros</option>' +
          data.genres.map(function(g) {
            return '<option value="' + esc(g.name) + '"' + (g.name === current ? ' selected' : '') + '>' + esc(g.name) + ' (' + fmtNum(g.count) + ')</option>';
          }).join('');
      })
      .catch(function() {});
  }

  function loadStatus() {
    return api('/api/status', { method: 'GET' })
      .then(function(r) { return r.json(); })
      .then(function(data) {
        state.statusData = data;
        renderOverview(data);
        if (state.view === 'artifacts') renderArtifacts();
        if (data && data.state && data.state.activeJobId && !state.jobId) {
          state.jobId = data.state.activeJobId;
          pollCurrentJob(true);
        }
      })
      .catch(function() {
        el('kpiStateNote').textContent = 'Estado: error de conexión';
      });
  }

  function renderOverview(data) {
    var meta = data && data.meta ? data.meta : null;
    var st = data && data.state ? data.state : { status: 'idle' };
    var manifest = data && data.manifest ? data.manifest : null;

    if (meta && meta.counts) {
      el('kpiMovies').textContent = fmtNum(meta.counts.movies);
      el('kpiSeries').textContent = fmtNum(meta.counts.series);
      el('kpiEpisodes').textContent = fmtNum(meta.counts.episodes);
      el('kpiServers').textContent = fmtNum(meta.counts.servers);
      el('kpiSeasonsNote').textContent = fmtNum(meta.counts.seasons) + ' temporadas';
      el('navTotalCount').textContent = fmtNum(meta.counts.total);
      el('sidebarSchema').textContent = 'Esquema ' + (meta.schema || 'pivote-catalog/1.0.0');
      el('catalogMetaLine').innerHTML =
        '<span>Modo ' + esc(meta.mode || 'full') + '</span>' +
        '<span aria-hidden="true">·</span>' +
        '<span>Actualizado ' + esc(fmtDate(meta.finishedAt || meta.generatedAt)) + '</span>' +
        '<span aria-hidden="true">·</span>' +
        '<span class="tabular">' + fmtNum(meta.counts.total) + ' títulos publicados</span>';
    } else {
      el('kpiMovies').textContent = '0';
      el('kpiSeries').textContent = '0';
      el('kpiEpisodes').textContent = '0';
      el('kpiServers').textContent = '0';
      el('kpiSeasonsNote').textContent = '0 temporadas';
      el('navTotalCount').textContent = '0';
      el('catalogMetaLine').textContent = 'Sin catálogo publicado todavía — crea tu primer título o ejecuta un scrape';
    }

    el('navFileCount').textContent = manifest && Array.isArray(manifest.files) ? String(manifest.files.length) : '0';
    var statusLabel = STATUS_LABELS[st.status] || st.status || 'Inactivo';
    el('kpiStateNote').textContent = 'Estado: ' + statusLabel;
  }

  /* ---- Selector de modo scrape ---- */
  function setMode(mode) {
    state.mode = (mode === 'lite' || mode === 'full') ? mode : 'fast';
    el('mode').value = state.mode;
    el('modeFastBtn').setAttribute('aria-pressed', state.mode === 'fast' ? 'true' : 'false');
    el('modeLiteBtn').setAttribute('aria-pressed', state.mode === 'lite' ? 'true' : 'false');
    el('modeFullBtn').setAttribute('aria-pressed', state.mode === 'full' ? 'true' : 'false');
    var hint = el('modeHint');
    if (hint) hint.textContent = MODE_HINTS[state.mode] || '';
  }

  el('modeFastBtn').addEventListener('click', function() { setMode('fast'); });
  el('modeLiteBtn').addEventListener('click', function() { setMode('lite'); });
  el('modeFullBtn').addEventListener('click', function() { setMode('full'); });

  /* ---- Motor paralelo adaptativo cliente (multi-carril + anti-503) ---- */
  function stopDriver() {
    state.drivingJobId = null;
    state.driver.runId++;
    state.driver.inFlight = 0;
    state.driver.throttled = false;
  }

  function fmtSeconds(sec) {
    if (!isFinite(sec) || sec < 0) return '0 s';
    var s = Math.round(sec);
    if (s < 60) return s + ' s';
    var m = Math.floor(s / 60);
    var rem = s % 60;
    if (m < 60) return m + 'm ' + rem + 's';
    var h = Math.floor(m / 60);
    return h + 'h ' + (m % 60) + 'm';
  }

  function fmtDuration(startIso, endIso) {
    if (!startIso) return '0 s';
    var start = new Date(startIso).getTime();
    var end = endIso ? new Date(endIso).getTime() : Date.now();
    if (!isFinite(start) || !isFinite(end) || end < start) return '0 s';
    return fmtSeconds((end - start) / 1000);
  }

  function computeThroughput(job) {
    if (!job || !job.startedAt) return { rateText: '', etaText: '' };
    var startMs = new Date(job.startedAt).getTime();
    var endMs = job.finished ? new Date(job.updatedAt).getTime() : Date.now();
    var elapsedSec = Math.max(0.5, (endMs - startMs) / 1000);

    if (job.phase === 'discover' && job.pages) {
      var doneP = job.pages.done || (Math.min(job.pages.movie, job.pages.maxMovie) + Math.min(job.pages.series, job.pages.maxSeries));
      var maxP = job.pages.maxMovie + job.pages.maxSeries;
      if (doneP > 0) {
        var pRate = doneP / elapsedSec;
        var pEta = maxP > doneP ? ((maxP - doneP) / pRate) : 0;
        return { rateText: pRate.toFixed(1) + ' págs/s', etaText: pEta > 1 ? ('ETA ~' + fmtSeconds(pEta)) : '' };
      }
    }
    if (job.phase === 'enrichTitles' && job.processed) {
      var proc = job.processed.titles || 0;
      var total = (job.discovered ? (job.discovered.movies + job.discovered.series) : 0);
      if (proc > 0) {
        var tRate = proc / elapsedSec;
        var tEta = total > proc ? ((total - proc) / tRate) : 0;
        return { rateText: tRate.toFixed(1) + ' títulos/s', etaText: tEta > 1 ? ('ETA ~' + fmtSeconds(tEta)) : '' };
      }
    }
    if (job.phase === 'enrichEpisodes' && job.processed) {
      var eps = job.processed.episodes || 0;
      var totEps = job.processed.totalEpisodes || 0;
      if (eps > 0) {
        var eRate = eps / elapsedSec;
        var eEta = totEps > eps ? ((totEps - eps) / eRate) : 0;
        return { rateText: eRate.toFixed(1) + ' eps/s', etaText: eEta > 1 ? ('ETA ~' + fmtSeconds(eEta)) : '' };
      }
    }
    if (job.phase === 'done' && job.processed && job.processed.titles > 0) {
      return { rateText: (job.processed.titles / elapsedSec).toFixed(1) + ' títulos/s', etaText: '' };
    }
    return { rateText: '', etaText: '' };
  }

  function computeProgress(job) {
    if (!job) return { pct: 0, label: 'Sin job activo' };
    if (job.phase === 'done') {
      var pub = job.meta && job.meta.counts ? fmtNum(job.meta.counts.total) + ' títulos publicados' : 'Catálogo publicado';
      return { pct: 100, label: 'Completado · ' + pub };
    }
    if (job.phase === 'cancelled') return { pct: 0, label: 'Cancelado manualmente' };
    if (job.phase === 'error') return { pct: 0, label: 'Detenido por error' };

    var totalDisc = (job.discovered ? (job.discovered.movies + job.discovered.series) : 0);
    var maxPages = (job.pages ? (job.pages.maxMovie + job.pages.maxSeries) : 0);
    var donePages = job.pages
      ? (job.pages.done || (Math.min(job.pages.movie, job.pages.maxMovie) + Math.min(job.pages.series, job.pages.maxSeries)))
      : 0;
    var perf = computeThroughput(job);
    var suffix = (perf.rateText ? (' · ' + perf.rateText) : '') + (perf.etaText ? (' · ' + perf.etaText) : '');

    if (job.phase === 'discover') {
      if (maxPages <= 0) return { pct: 5, label: 'Descubriendo listados de películas y series…' };
      var p = Math.min(25, Math.max(6, Math.round((donePages / maxPages) * 25)));
      return { pct: p, label: 'Descubriendo listados (' + fmtNum(donePages) + '/' + fmtNum(maxPages) + ' páginas)' + suffix };
    }
    if (job.phase === 'enrichTitles') {
      var proc = job.processed ? job.processed.titles : 0;
      var span = job.mode === 'full' ? 40 : 65;
      var ratio = totalDisc > 0 ? Math.min(1, proc / totalDisc) : 0.2;
      var pct = Math.min(25 + span, 25 + Math.round(ratio * span));
      return { pct: pct, label: 'Extrayendo fichas (' + fmtNum(proc) + ' de ' + fmtNum(totalDisc) + ')' + suffix };
    }
    if (job.phase === 'enrichEpisodes') {
      var eps = job.processed ? job.processed.episodes : 0;
      var totEps = job.processed ? (job.processed.totalEpisodes || 0) : 0;
      var epRatio = totEps > 0 ? Math.min(1, eps / totEps) : 0.5;
      var epPct = Math.min(92, 65 + Math.round(epRatio * 27));
      var epTxt = totEps > 0 ? (fmtNum(eps) + ' de ' + fmtNum(totEps)) : (fmtNum(eps) + ' procesados');
      return { pct: epPct, label: 'Extrayendo servidores de episodios (' + epTxt + ')' + suffix };
    }
    if (job.phase === 'assemble') {
      return { pct: 95, label: 'Ensamblando y publicando artefactos del catálogo…' };
    }
    return { pct: 10, label: 'En ejecución…' };
  }

  function updatePhaseStepper(job) {
    var order = ['discover', 'enrichTitles', 'enrichEpisodes', 'assemble'];
    var steps = el('phaseStepper').querySelectorAll('.step-item');
    var currentIdx = job ? order.indexOf(job.phase) : -1;

    for (var i = 0; i < steps.length; i++) {
      var item = steps[i];
      var phase = item.getAttribute('data-phase');
      var stEl = item.querySelector('.step-state');
      var stepState = 'pending';
      var label = 'Pendiente';

      if (job) {
        if (job.mode !== 'full' && phase === 'enrichEpisodes') {
          stepState = 'pending';
          label = 'Bajo demanda (' + job.mode + ')';
        } else if (job.phase === 'done') {
          stepState = 'done';
          label = 'Completado';
        } else if (job.phase === 'error') {
          var errIdx = (job.discovered && (job.discovered.movies + job.discovered.series) === 0) ? 0
            : (job.processed && job.processed.titles === 0 ? 1 : 2);
          if (i < errIdx) { stepState = 'done'; label = 'Completado'; }
          else if (i === errIdx) { stepState = 'error'; label = 'Detenido'; }
        } else if (job.phase === 'cancelled') {
          stepState = 'pending';
          label = 'Cancelado';
        } else if (currentIdx >= 0) {
          if (i < currentIdx) { stepState = 'done'; label = 'Completado'; }
          else if (i === currentIdx) { stepState = 'active'; label = 'En curso'; }
        }
      }

      item.setAttribute('data-state', stepState);
      stEl.textContent = label;
    }
  }

  function renderJobPanel(job) {
    state.activeJob = job;
    updatePhaseStepper(job);

    if (!job) {
      el('jobSummaryLine').textContent = 'Sin ningún job activo. Elige un modo y pulsa «Iniciar scrape».';
      el('jobProgressWrap').hidden = true;
      el('jobMetricsGrid').hidden = true;
      el('jobFooterMeta').hidden = true;
      el('jobErrorBanner').hidden = true;
      el('stepNowBtn').hidden = true;
      el('cancelBtn').hidden = true;
      el('resumeBtn').hidden = true;
      return;
    }

    var phaseText = PHASE_LABELS[job.phase] || job.phase;
    var statusText = STATUS_LABELS[job.status] || job.status;
    var stClass = 'state-' + (job.status || 'idle');
    var scopeText = job.pageLimit ? ('Límite ' + job.pageLimit + ' pág/sección') : 'Catálogo completo';
    var isDriving = state.drivingJobId === job.jobId;
    var lanesTag = isDriving
      ? (' · ' + state.driver.activeLanes + '/' + state.driver.targetLanes + ' carriles' + (state.driver.throttled ? ' (auto-regulado)' : ''))
      : '';

    el('jobSummaryLine').innerHTML =
      '<span class="' + stClass + '">' + esc(statusText) + '</span>' +
      ' · Fase: <strong>' + esc(phaseText) + '</strong>' +
      ' · Modo <span class="mono">' + esc(job.mode) + '</span>' +
      (job.incremental ? ' · Incremental' : '') +
      ' · ' + esc(scopeText) +
      esc(lanesTag);

    var prog = computeProgress(job);
    el('jobProgressWrap').hidden = false;
    el('jobProgressLabel').textContent = prog.label;
    el('jobProgressPct').textContent = prog.pct + '%';
    el('jobProgressBar').setAttribute('aria-valuenow', String(prog.pct));
    var fill = el('jobProgressFill');
    fill.style.width = prog.pct + '%';
    fill.setAttribute('data-status', job.status || 'running');

    if (job.lastError) {
      el('jobErrorBanner').hidden = false;
      el('jobErrorBanner').textContent = 'Error en ejecución: ' + job.lastError;
    } else {
      el('jobErrorBanner').hidden = true;
    }

    var pMov = job.pages ? Math.min(job.pages.movie, job.pages.maxMovie) : 0;
    var pSer = job.pages ? Math.min(job.pages.series, job.pages.maxSeries) : 0;
    var maxMov = job.pages ? job.pages.maxMovie : 0;
    var maxSer = job.pages ? job.pages.maxSeries : 0;
    var doneP = job.pages ? (job.pages.done || (pMov + pSer)) : 0;
    var discMov = job.discovered ? job.discovered.movies : 0;
    var discSer = job.discovered ? job.discovered.series : 0;
    var procTit = job.processed ? job.processed.titles : 0;
    var procEp = job.processed ? job.processed.episodes : 0;
    var totEp = job.processed ? (job.processed.totalEpisodes || 0) : 0;
    var totalDisc = discMov + discSer;
    var perf = computeThroughput(job);

    el('jobMetricsGrid').hidden = false;
    el('jmPages').textContent = (maxMov || maxSer) ? (fmtNum(Math.min(doneP, maxMov + maxSer)) + ' / ' + fmtNum(maxMov + maxSer)) : 'Iniciando…';
    el('jmPagesSub').textContent = 'Pel. ' + fmtNum(pMov) + '/' + fmtNum(maxMov) + ' · Ser. ' + fmtNum(pSer) + '/' + fmtNum(maxSer);
    el('jmDiscovered').textContent = fmtNum(totalDisc);
    el('jmDiscoveredSub').textContent = fmtNum(discMov) + ' películas · ' + fmtNum(discSer) + ' series';
    el('jmProcessed').textContent = fmtNum(procTit) + ' títulos';

    var subParts = [];
    if (perf.rateText) subParts.push(perf.rateText);
    if (job.mode === 'full') {
      subParts.push(totEp > 0 ? (fmtNum(procEp) + '/' + fmtNum(totEp) + ' eps') : (fmtNum(procEp) + ' eps'));
    } else if (state.driver.skippedTotal > 0 && job.incremental) {
      subParts.push(fmtNum(state.driver.skippedTotal) + ' omitidos');
    } else {
      subParts.push('Servidores bajo demanda');
    }
    el('jmProcessedSub').textContent = subParts.join(' · ');

    el('jmDuration').textContent = fmtDuration(job.startedAt, job.finished ? job.updatedAt : null);
    var errEl = el('jmErrorsSub');
    errEl.textContent = fmtNum(job.errors || 0) + (job.errors === 1 ? ' error' : ' errores');
    errEl.style.color = (job.errors > 0) ? 'var(--danger)' : 'var(--ink-secondary)';

    el('jobFooterMeta').hidden = false;
    el('jmIdLine').textContent = 'ID: ' + job.jobId;
    el('jmTimeLine').textContent = 'Iniciado ' + fmtDate(job.startedAt) + ' · Actualizado ' + fmtDate(job.updatedAt);

    el('stepNowBtn').hidden = !(job.status === 'running' && !isDriving);
    el('cancelBtn').hidden = job.status !== 'running';
    el('resumeBtn').hidden = !(job.phase === 'cancelled' || job.phase === 'error');
  }

  function desiredLanesForJob(job, maxAllowed) {
    if (!job) return 1;
    if (job.phase === 'assemble') return 1;
    if (job.phase === 'discover' && job.pages && (job.pages.maxMovie + job.pages.maxSeries) <= 0) return 1;
    return Math.max(1, maxAllowed);
  }

  function isTransientError(err) {
    var st = err && err.status;
    if (!st) return true;
    return st === 408 || st === 425 || st === 429 || (st >= 500 && st <= 526);
  }

  function driveJob(jobId) {
    if (!jobId || state.drivingJobId === jobId) return;
    var targetLanes = Math.max(1, Math.min(6, Number((el('concurrency') && el('concurrency').value) || 4)));
    state.drivingJobId = jobId;
    var runId = ++state.driver.runId;
    state.driver.targetLanes = targetLanes;
    state.driver.activeLanes = 1;
    state.driver.inFlight = 0;
    state.driver.startedAt = Date.now();
    state.driver.skippedTotal = 0;
    state.driver.throttled = false;

    if (state.activeJob && state.activeJob.jobId === jobId) {
      el('stepNowBtn').hidden = true;
    }

    var consecutiveErrors = 0;
    var cleanStreak = 0;
    var finishedHandled = false;

    function maybeLaunchLanes() {
      if (state.drivingJobId !== jobId || state.driver.runId !== runId || finishedHandled) return;
      var cap = desiredLanesForJob(state.activeJob, state.driver.activeLanes);
      while (state.driver.inFlight < cap) launchOne();
    }

    function finishJob(job) {
      if (finishedHandled) return;
      finishedHandled = true;
      stopDriver();
      renderJobPanel(job);
      loadStatus();
      loadJobsHistory();
      if (job.phase === 'done') {
        var total = job.meta && job.meta.counts ? job.meta.counts.total : (job.processed ? job.processed.titles : 0);
        var dur = fmtDuration(job.startedAt, job.updatedAt);
        showMsg('Scrape completado en ' + dur + ' (' + fmtNum(total) + ' títulos publicados).', 'ok');
        showToast('Scrape completado (' + fmtNum(total) + ' títulos)', 'ok');
      } else if (job.phase === 'error') {
        showMsg('El scrape se detuvo: ' + (job.lastError || 'error desconocido'), 'error');
      }
    }

    function launchOne() {
      if (state.drivingJobId !== jobId || state.driver.runId !== runId || finishedHandled) return;
      state.driver.inFlight++;

      api('/api/scrape/' + encodeURIComponent(jobId) + '/step', { method: 'POST' })
        .then(parseJsonResponse)
        .then(function(j) {
          state.driver.inFlight = Math.max(0, state.driver.inFlight - 1);
          if (state.drivingJobId !== jobId || state.driver.runId !== runId || finishedHandled) return;

          consecutiveErrors = 0;
          cleanStreak++;
          if (j && j.metrics && j.metrics.skipped) state.driver.skippedTotal += j.metrics.skipped;

          if (state.driver.activeLanes < state.driver.targetLanes) {
            var readyToFanOut = j && j.job && (
              j.job.phase === 'enrichTitles' ||
              j.job.phase === 'enrichEpisodes' ||
              (j.job.phase === 'discover' && j.job.pages && (j.job.pages.maxMovie + j.job.pages.maxSeries) > 0)
            );
            if (readyToFanOut) {
              if (!state.driver.throttled) {
                state.driver.activeLanes = state.driver.targetLanes;
              } else if (cleanStreak >= 4) {
                state.driver.activeLanes = Math.min(state.driver.targetLanes, state.driver.activeLanes + 1);
                cleanStreak = 0;
                if (state.driver.activeLanes >= state.driver.targetLanes) {
                  state.driver.throttled = false;
                  showMsg('', '');
                }
              }
            }
          }

          if (j && j.job) {
            renderJobPanel(j.job);
            if (j.done || j.job.status !== 'running') {
              finishJob(j.job);
              return;
            }
          }

          setTimeout(maybeLaunchLanes, (j && j.busy) ? 240 : 0);
        })
        .catch(function(err) {
          state.driver.inFlight = Math.max(0, state.driver.inFlight - 1);
          if (state.drivingJobId !== jobId || state.driver.runId !== runId || finishedHandled) return;

          consecutiveErrors++;
          cleanStreak = 0;

          if (isTransientError(err) && consecutiveErrors <= 15) {
            if (state.driver.activeLanes > 1) {
              state.driver.activeLanes = Math.max(1, Math.floor(state.driver.activeLanes / 2));
              state.driver.throttled = true;
            }
            var waitMs = Math.min(10000, Math.round(700 * Math.pow(1.45, Math.min(consecutiveErrors - 1, 7)) + Math.random() * 350));
            showMsg('Auto-regulando a ' + state.driver.activeLanes + ' carril(es) tras ' + err.message + ' · reintento ' + consecutiveErrors + '/15…', 'warn');
            if (state.activeJob) renderJobPanel(state.activeJob);
            setTimeout(maybeLaunchLanes, waitMs);
            return;
          }

          stopDriver();
          showMsg('Paso pausado por error: ' + err.message + '. Pulsa «Continuar» para seguir sin perder progreso.', 'error');
          if (state.activeJob) renderJobPanel(state.activeJob);
        });
    }

    maybeLaunchLanes();
  }

  function pollCurrentJob(autoDrive) {
    if (!state.jobId) return;
    api('/api/scrape/' + encodeURIComponent(state.jobId), { method: 'GET' })
      .then(parseJsonResponse)
      .then(function(j) {
        if (!j || !j.job) return;
        renderJobPanel(j.job);
        if (autoDrive && j.job.status === 'running' && !state.drivingJobId) driveJob(j.job.jobId);
      })
      .catch(function() {});
  }

  function loadJobsHistory() {
    api('/api/scrape', { method: 'GET' })
      .then(function(r) { return r.json(); })
      .then(function(j) {
        state.jobs = (j && Array.isArray(j.jobs)) ? j.jobs : [];
        renderJobsTable();
        if (!state.jobId && state.jobs.length > 0) {
          state.jobId = state.jobs[0].jobId;
          renderJobPanel(state.jobs[0]);
          if (state.jobs[0].status === 'running' && !state.drivingJobId) driveJob(state.jobs[0].jobId);
        }
      })
      .catch(function() {});
  }

  function renderJobsTable() {
    var tbody = el('jobsTableBody');
    if (!state.jobs.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="color:var(--ink-muted);text-align:center;padding:20px">Aún no hay jobs registrados en esta sesión.</td></tr>';
      return;
    }
    tbody.innerHTML = state.jobs.map(function(job) {
      var stClass = 'state-' + (job.status || 'idle');
      var stLabel = STATUS_LABELS[job.status] || job.status;
      var phLabel = PHASE_LABELS[job.phase] || job.phase;
      var canResume = job.phase === 'cancelled' || job.phase === 'error';
      var modeTag = job.mode + (job.incremental ? '+inc' : '') + (job.pageLimit ? ' (' + job.pageLimit + 'p)' : '');
      return '<tr>' +
        '<td class="mono">' + esc(job.jobId) + '</td>' +
        '<td>' + esc(modeTag) + '</td>' +
        '<td>' + esc(phLabel) + '</td>' +
        '<td><span class="' + stClass + '">' + esc(stLabel) + '</span></td>' +
        '<td class="col-num">' + fmtNum(job.processed ? job.processed.titles : 0) + '</td>' +
        '<td class="col-num">' + fmtNum(job.errors) + '</td>' +
        '<td class="col-actions">' +
          '<button type="button" class="btn btn-xs" data-select-job="' + esc(job.jobId) + '">Ver</button>' +
          (canResume ? ' <button type="button" class="btn btn-xs" data-resume-job="' + esc(job.jobId) + '">Reanudar</button>' : '') +
        '</td>' +
      '</tr>';
    }).join('');
  }

  el('jobsTableBody').addEventListener('click', function(e) {
    var target = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!target) return;
    var selectId = target.getAttribute('data-select-job');
    var resumeId = target.getAttribute('data-resume-job');
    if (selectId) { state.jobId = selectId; pollCurrentJob(false); }
    else if (resumeId) { resumeJobById(resumeId); }
  });

  el('start').addEventListener('click', function() {
    showMsg('', '');
    var mode = el('mode').value || state.mode;
    var pageLimit = Number(el('pageLimit').value || 0);
    var incremental = Boolean(el('incremental') && el('incremental').checked);
    var lanes = Number((el('concurrency') && el('concurrency').value) || 4);
    var payload = { mode: mode, incremental: incremental };
    if (pageLimit > 0) payload.pageLimit = pageLimit;

    el('start').disabled = true;
    api('/api/scrape', { method: 'POST', body: JSON.stringify(payload) })
      .then(parseJsonResponse)
      .then(function(j) {
        state.jobId = j.jobId;
        if (j.job) renderJobPanel(j.job);
        showMsg('Scrape iniciado (' + mode + (incremental ? ' incremental' : '') + ' · ' + lanes + ' carriles paralelos)…', 'ok');
        loadJobsHistory();
        loadStatus();
        driveJob(j.jobId);
      })
      .catch(function(err) { showMsg('Error: ' + err.message, 'error'); })
      .finally(function() { el('start').disabled = false; });
  });

  el('stepNowBtn').addEventListener('click', function() {
    if (state.jobId) {
      showMsg('Continuando extracción paso a paso…', '');
      driveJob(state.jobId);
    }
  });

  el('cancelBtn').addEventListener('click', function() {
    if (!state.jobId) return;
    stopDriver();
    api('/api/scrape/' + encodeURIComponent(state.jobId) + '/cancel', { method: 'POST' })
      .then(parseJsonResponse)
      .then(function(j) {
        showMsg('Job cancelado: ' + j.jobId, 'warn');
        pollCurrentJob(false);
        loadJobsHistory();
        loadStatus();
      })
      .catch(function(err) { showMsg('Error al cancelar: ' + err.message, 'error'); });
  });

  function resumeJobById(jobId) {
    api('/api/scrape/' + encodeURIComponent(jobId) + '/resume', { method: 'POST' })
      .then(parseJsonResponse)
      .then(function(j) {
        state.jobId = j.jobId;
        if (j.job) renderJobPanel(j.job);
        showMsg('Job reanudado: continuando extracción…', 'ok');
        loadJobsHistory();
        loadStatus();
        driveJob(j.jobId);
      })
      .catch(function(err) { showMsg('Error al reanudar: ' + err.message, 'error'); });
  }

  el('resumeBtn').addEventListener('click', function() { if (state.jobId) resumeJobById(state.jobId); });
  el('refreshJobsBtn').addEventListener('click', loadJobsHistory);

  /* ---- Gestor / Explorador de catálogo (Tabla + Tarjetas + Selección en lote) ---- */
  function syncViewModeButtons() {
    var btns = document.querySelectorAll('[data-view-mode]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', btns[i].getAttribute('data-view-mode') === state.explorer.viewMode ? 'true' : 'false');
    }
  }
  syncViewModeButtons();

  function selectedList() {
    var out = [];
    for (var k in state.explorer.selected) {
      if (Object.prototype.hasOwnProperty.call(state.explorer.selected, k)) {
        out.push(state.explorer.selected[k]);
      }
    }
    return out;
  }

  function updateBulkBar() {
    var list = selectedList();
    var bar = el('bulkBar');
    if (!bar) return;
    if (list.length === 0) {
      bar.hidden = true;
    } else {
      bar.hidden = false;
      el('bulkCountLabel').textContent = fmtNum(list.length) + (list.length === 1 ? ' título seleccionado' : ' títulos seleccionados');
    }
    var selectAll = el('selectAllPage');
    if (selectAll) {
      var items = state.explorer.items;
      var allSelected = items.length > 0 && items.every(function(it) { return Boolean(state.explorer.selected[it.type + ':' + it.slug]); });
      selectAll.checked = allSelected;
    }
  }

  function loadExplorer() {
    var ex = state.explorer;
    var params = new URLSearchParams();
    if (ex.q) params.set('q', ex.q);
    if (ex.type) params.set('type', ex.type);
    if (ex.source) params.set('source', ex.source);
    if (ex.genre) params.set('genre', ex.genre);
    if (ex.year && /^\\d{4}$/.test(ex.year)) params.set('year', ex.year);
    if (ex.sort) params.set('sort', ex.sort);
    params.set('limit', String(ex.limit));
    params.set('offset', String(ex.offset));

    api('/api/search?' + params.toString(), { method: 'GET' })
      .then(parseJsonResponse)
      .then(function(data) {
        ex.total = data.total || 0;
        ex.items = Array.isArray(data.items) ? data.items : [];
        renderExplorer(null);
      })
      .catch(function(err) {
        ex.total = 0;
        ex.items = [];
        renderExplorer(err.message);
      });
  }

  function renderExplorer(errorMessage) {
    var ex = state.explorer;
    el('explorerCountLine').textContent = fmtNum(ex.total) + (ex.total === 1 ? ' resultado' : ' resultados');

    if (errorMessage || ex.items.length === 0) {
      el('explorerTableWrap').hidden = true;
      el('explorerGrid').hidden = true;
      el('explorerPagination').hidden = true;
      el('explorerEmpty').hidden = false;
      el('explorerEmptyTitle').textContent = errorMessage ? 'Catálogo aún vacío' : 'Sin resultados';
      el('explorerEmptyDesc').textContent = errorMessage
        ? 'Todavía no hay títulos publicados. Puedes crear tu primera película o serie ahora mismo.'
        : 'Prueba con otro término o limpia los filtros activos.';
      updateBulkBar();
      return;
    }

    el('explorerEmpty').hidden = true;
    el('explorerPagination').hidden = false;

    if (ex.viewMode === 'grid') {
      el('explorerTableWrap').hidden = true;
      el('explorerGrid').hidden = false;
      el('explorerGrid').innerHTML = ex.items.map(function(item) {
        var key = item.type + ':' + item.slug;
        var isSel = Boolean(state.explorer.selected[key]);
        var typeLabel = item.type === 'series' ? 'Serie' : 'Película';
        var initial = (item.title || '?').slice(0, 2).toUpperCase();
        var posterHtml = item.poster
          ? '<img class="media-card-poster" src="' + esc(item.poster) + '" alt="Portada de ' + esc(item.title) + '" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.display=\\'none\\';this.nextElementSibling.style.display=\\'flex\\'">' +
            '<div class="media-card-fallback" style="display:none"><span class="media-card-fallback-code">' + esc(initial) + '</span><span>' + esc(typeLabel) + '</span></div>'
          : '<div class="media-card-fallback"><span class="media-card-fallback-code">' + esc(initial) + '</span><span>' + esc(typeLabel) + '</span></div>';

        var metaBits = [typeLabel];
        if (item.year) metaBits.push(String(item.year));
        if (item.rating != null) metaBits.push(Number(item.rating).toFixed(1) + '/10');
        if (item.type === 'series' && item.episodesCount) metaBits.push(item.episodesCount + ' eps');
        if (item.source === 'vix') metaBits.push('ViX');
        else if (item.source === 'manual') metaBits.push('Manual');

        return '<article class="media-card' + (isSel ? ' is-selected' : '') + '">' +
          '<div class="media-card-poster-wrap">' +
            posterHtml +
            '<label class="media-card-check" title="Seleccionar"><input type="checkbox" class="row-check" data-select-key="' + esc(key) + '" data-item-type="' + esc(item.type) + '" data-item-slug="' + esc(item.slug) + '" data-item-title="' + esc(item.title) + '"' + (isSel ? ' checked' : '') + '></label>' +
          '</div>' +
          '<div class="media-card-body">' +
            '<div class="media-card-title" title="' + esc(item.title) + '">' + esc(item.title) + '</div>' +
            '<div class="media-card-meta">' + esc(metaBits.join(' · ')) + '</div>' +
            '<div class="media-card-actions">' +
              '<button type="button" class="btn btn-xs" data-open-type="' + esc(item.type) + '" data-open-slug="' + esc(item.slug) + '">Ver</button>' +
              '<button type="button" class="btn btn-primary btn-xs" data-edit-type="' + esc(item.type) + '" data-edit-slug="' + esc(item.slug) + '">Editar</button>' +
              '<button type="button" class="btn btn-danger btn-xs" style="flex:0" data-del-type="' + esc(item.type) + '" data-del-slug="' + esc(item.slug) + '" data-del-title="' + esc(item.title) + '" title="Eliminar">×</button>' +
            '</div>' +
          '</div>' +
        '</article>';
      }).join('');
    } else {
      el('explorerGrid').hidden = true;
      el('explorerTableWrap').hidden = false;
      el('explorerTableBody').innerHTML = ex.items.map(function(item) {
        var key = item.type + ':' + item.slug;
        var isSel = Boolean(state.explorer.selected[key]);
        var typeLabel = item.type === 'series' ? 'Serie' : 'Película';
        var srcName = sourceLabel(item.source);
        var initial = (item.title || '?').slice(0, 2).toUpperCase();
        var posterHtml = item.poster
          ? '<img class="poster-thumb" src="' + esc(item.poster) + '" alt="Portada de ' + esc(item.title) + '" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.display=\\'none\\';this.nextElementSibling.style.display=\\'flex\\'">' +
            '<div class="poster-fallback" style="display:none" aria-hidden="true">' + esc(initial) + '</div>'
          : '<div class="poster-fallback" aria-hidden="true">' + esc(initial) + '</div>';

        var ratingText = item.rating != null ? Number(item.rating).toFixed(1) : '—';
        var genresText = Array.isArray(item.genres) && item.genres.length ? item.genres.slice(0, 3).join(' · ') : '—';
        var seriesMeta = item.type === 'series' && item.episodesCount ? (' · ' + item.episodesCount + ' eps') : '';
        var typeWithSrc = srcName ? (typeLabel + ' · ' + srcName) : typeLabel;

        return '<tr>' +
          '<td class="col-check"><input type="checkbox" class="row-check" data-select-key="' + esc(key) + '" data-item-type="' + esc(item.type) + '" data-item-slug="' + esc(item.slug) + '" data-item-title="' + esc(item.title) + '"' + (isSel ? ' checked' : '') + ' aria-label="Seleccionar ' + esc(item.title) + '"></td>' +
          '<td><div class="title-cell">' + posterHtml +
            '<div style="min-width:0"><span class="title-name">' + esc(item.title) + '</span>' +
            '<span class="title-slug">' + esc(item.slug) + esc(seriesMeta) + '</span></div></div></td>' +
          '<td style="white-space:nowrap">' + esc(typeWithSrc) + '</td>' +
          '<td class="hide-mobile" style="color:var(--ink-secondary);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(genresText) + '</td>' +
          '<td class="col-num">' + (item.year ? esc(item.year) : '—') + '</td>' +
          '<td class="col-num">' + esc(ratingText) + '</td>' +
          '<td class="col-actions"><div class="action-group">' +
            '<button type="button" class="btn btn-xs" data-open-type="' + esc(item.type) + '" data-open-slug="' + esc(item.slug) + '">Ver</button>' +
            '<button type="button" class="btn btn-xs" data-edit-type="' + esc(item.type) + '" data-edit-slug="' + esc(item.slug) + '">Editar</button>' +
            '<button type="button" class="btn btn-xs hide-mobile" data-dup-type="' + esc(item.type) + '" data-dup-slug="' + esc(item.slug) + '">Duplicar</button>' +
            '<button type="button" class="btn btn-danger btn-xs" data-del-type="' + esc(item.type) + '" data-del-slug="' + esc(item.slug) + '" data-del-title="' + esc(item.title) + '">Eliminar</button>' +
          '</div></td>' +
        '</tr>';
      }).join('');
    }

    var start = ex.offset + 1;
    var end = Math.min(ex.offset + ex.items.length, ex.total);
    el('pageInfo').textContent = 'Mostrando ' + fmtNum(start) + '–' + fmtNum(end) + ' de ' + fmtNum(ex.total);
    el('prevPageBtn').disabled = ex.offset <= 0;
    el('nextPageBtn').disabled = ex.offset + ex.limit >= ex.total;
    updateBulkBar();
  }

  function handleExplorerInteraction(e) {
    var chk = e.target && e.target.closest ? e.target.closest('input[data-select-key]') : null;
    if (chk) {
      var key = chk.getAttribute('data-select-key');
      if (chk.checked) {
        state.explorer.selected[key] = {
          type: chk.getAttribute('data-item-type'),
          slug: chk.getAttribute('data-item-slug'),
          title: chk.getAttribute('data-item-title')
        };
      } else {
        delete state.explorer.selected[key];
      }
      var card = chk.closest('.media-card');
      if (card) card.classList.toggle('is-selected', chk.checked);
      updateBulkBar();
      return;
    }

    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn) return;

    if (btn.hasAttribute('data-open-type')) {
      openTitleDetail(btn.getAttribute('data-open-type'), btn.getAttribute('data-open-slug'));
      return;
    }
    if (btn.hasAttribute('data-edit-type')) {
      openEditorEdit(btn.getAttribute('data-edit-type'), btn.getAttribute('data-edit-slug'));
      return;
    }
    if (btn.hasAttribute('data-dup-type')) {
      openEditorDuplicate(btn.getAttribute('data-dup-type'), btn.getAttribute('data-dup-slug'));
      return;
    }
    if (btn.hasAttribute('data-del-type')) {
      confirmAndDeleteTitle(
        btn.getAttribute('data-del-type'),
        btn.getAttribute('data-del-slug'),
        btn.getAttribute('data-del-title')
      );
    }
  }

  el('explorerTableBody').addEventListener('click', handleExplorerInteraction);
  el('explorerGrid').addEventListener('click', handleExplorerInteraction);

  el('selectAllPage').addEventListener('change', function() {
    var checked = this.checked;
    for (var i = 0; i < state.explorer.items.length; i++) {
      var it = state.explorer.items[i];
      var k = it.type + ':' + it.slug;
      if (checked) state.explorer.selected[k] = { type: it.type, slug: it.slug, title: it.title };
      else delete state.explorer.selected[k];
    }
    renderExplorer(null);
  });

  el('bulkSelectPageBtn').addEventListener('click', function() {
    for (var i = 0; i < state.explorer.items.length; i++) {
      var it = state.explorer.items[i];
      state.explorer.selected[it.type + ':' + it.slug] = { type: it.type, slug: it.slug, title: it.title };
    }
    renderExplorer(null);
  });

  el('bulkClearBtn').addEventListener('click', function() {
    state.explorer.selected = {};
    renderExplorer(null);
  });

  el('bulkExportBtn').addEventListener('click', function() {
    var list = selectedList();
    if (!list.length) return;
    downloadJsonFile('pivote-seleccion-' + list.length + '.json', {
      exportedAt: new Date().toISOString(),
      count: list.length,
      items: list
    });
    showToast('Exportados ' + list.length + ' títulos en JSON', 'ok');
  });

  el('bulkDeleteBtn').addEventListener('click', function() {
    var list = selectedList();
    if (!list.length) return;
    askConfirm(
      'Eliminar ' + list.length + (list.length === 1 ? ' título' : ' títulos'),
      'Esta acción eliminará los títulos seleccionados de D1 y de sus shards KV inmediatamente.',
      'Eliminar ' + list.length
    ).then(function(ok) {
      if (!ok) return;
      api('/api/titles/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ items: list.map(function(x) { return { type: x.type, slug: x.slug }; }) })
      })
        .then(parseJsonResponse)
        .then(function(res) {
          state.explorer.selected = {};
          showToast('Eliminados ' + fmtNum(res.deletedCount) + ' títulos correctamente', 'ok');
          loadStatus();
          loadGenres();
          loadExplorer();
        })
        .catch(function(err) { showToast('Error al eliminar en lote: ' + err.message, 'error'); });
    });
  });

  function confirmAndDeleteTitle(type, slug, titleName) {
    askConfirm(
      'Eliminar «' + (titleName || slug) + '»',
      'Se eliminará de D1, de su shard KV y del índice público de búsqueda.',
      'Eliminar'
    ).then(function(ok) {
      if (!ok) return Promise.resolve(false);
      return api('/api/title/' + encodeURIComponent(type) + '/' + encodeURIComponent(slug), { method: 'DELETE' })
        .then(parseJsonResponse)
        .then(function() {
          delete state.explorer.selected[type + ':' + slug];
          showToast('Título eliminado: ' + (titleName || slug), 'ok');
          loadStatus();
          loadGenres();
          if (state.view === 'editor') setView('explorer');
          else loadExplorer();
          return true;
        })
        .catch(function(err) {
          showToast('Error al eliminar: ' + err.message, 'error');
          return false;
        });
    });
  }

  el('searchInput').addEventListener('input', function() {
    var val = this.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function() {
      state.explorer.q = val;
      state.explorer.offset = 0;
      loadExplorer();
    }, 180);
  });

  var typeBtns = document.querySelectorAll('[data-type-filter]');
  for (var t = 0; t < typeBtns.length; t++) {
    typeBtns[t].addEventListener('click', function() {
      state.explorer.type = this.getAttribute('data-type-filter');
      state.explorer.offset = 0;
      for (var k = 0; k < typeBtns.length; k++) {
        typeBtns[k].setAttribute('aria-pressed', typeBtns[k] === this ? 'true' : 'false');
      }
      loadExplorer();
    });
  }

  el('sourceFilter').addEventListener('change', function() {
    state.explorer.source = this.value;
    state.explorer.offset = 0;
    loadExplorer();
  });

  el('genreFilter').addEventListener('change', function() {
    state.explorer.genre = this.value;
    state.explorer.offset = 0;
    loadExplorer();
  });

  el('yearFilter').addEventListener('input', function() {
    var val = this.value.replace(/[^\\d]/g, '').slice(0, 4);
    this.value = val;
    if (val.length === 0 || val.length === 4) {
      state.explorer.year = val;
      state.explorer.offset = 0;
      loadExplorer();
    }
  });

  el('sortSelect').addEventListener('change', function() {
    state.explorer.sort = this.value;
    state.explorer.offset = 0;
    loadExplorer();
  });

  var viewModeBtns = document.querySelectorAll('[data-view-mode]');
  for (var vm = 0; vm < viewModeBtns.length; vm++) {
    viewModeBtns[vm].addEventListener('click', function() {
      state.explorer.viewMode = this.getAttribute('data-view-mode') === 'grid' ? 'grid' : 'table';
      try { localStorage.setItem('pivote_view_mode', state.explorer.viewMode); } catch (_) {}
      syncViewModeButtons();
      renderExplorer(null);
    });
  }

  el('clearFiltersBtn').addEventListener('click', function() {
    state.explorer.q = '';
    state.explorer.type = '';
    state.explorer.source = '';
    state.explorer.genre = '';
    state.explorer.year = '';
    state.explorer.sort = '';
    state.explorer.offset = 0;
    el('searchInput').value = '';
    el('sourceFilter').value = '';
    el('genreFilter').value = '';
    el('yearFilter').value = '';
    el('sortSelect').value = '';
    for (var k = 0; k < typeBtns.length; k++) {
      typeBtns[k].setAttribute('aria-pressed', typeBtns[k].getAttribute('data-type-filter') === '' ? 'true' : 'false');
    }
    loadExplorer();
  });

  el('prevPageBtn').addEventListener('click', function() {
    state.explorer.offset = Math.max(0, state.explorer.offset - state.explorer.limit);
    loadExplorer();
  });

  el('nextPageBtn').addEventListener('click', function() {
    state.explorer.offset += state.explorer.limit;
    loadExplorer();
  });

  /* ---- EDITOR STUDIO (CREAR / EDITAR / DUPLICAR) ---- */
  function emptyDraft(type) {
    return {
      type: type === 'series' ? 'series' : 'movie',
      source: 'manual',
      externalId: '',
      accessTier: '',
      title: '',
      originalTitle: '',
      slug: '',
      year: '',
      rating: '',
      duration: '',
      imdbId: '',
      genres: '',
      countries: '',
      studios: '',
      cast: '',
      trailer: '',
      synopsis: '',
      poster: '',
      hero: '',
      url: '',
      servers: [],
      seasons: type === 'series' ? [{ number: 1, title: '', episodes: [] }] : []
    };
  }

  function namesToCsv(arr) {
    if (!Array.isArray(arr)) return '';
    return arr.map(function(x) { return typeof x === 'string' ? x : (x && x.name ? x.name : ''); })
      .filter(Boolean)
      .join(', ');
  }

  function titleToDraft(t) {
    var seasons = Array.isArray(t.seasons) ? t.seasons.map(function(s) {
      return {
        number: Number(s.number) || 1,
        title: s.title || '',
        episodes: Array.isArray(s.episodes) ? s.episodes.map(function(ep) {
          return {
            season: Number(ep.season || s.number) || 1,
            number: Number(ep.number) || 1,
            title: ep.title || ('Episodio ' + ep.number),
            description: ep.description || '',
            image: ep.image || '',
            duration: ep.duration != null ? String(ep.duration) : '',
            premiere: Boolean(ep.premiere),
            imdbId: ep.imdbId || '',
            externalId: ep.externalId || '',
            servers: Array.isArray(ep.servers) ? ep.servers.map(function(sv) {
              return {
                name: sv.name || 'Servidor',
                url: sv.url || '',
                language: (sv.language || 'LAT').toUpperCase(),
                kind: sv.kind === 'download' ? 'download' : 'stream'
              };
            }) : []
          };
        }) : []
      };
    }) : [];

    return {
      type: t.type === 'series' ? 'series' : 'movie',
      source: t.source || '',
      externalId: t.externalId || '',
      accessTier: t.accessTier || '',
      title: t.title || '',
      originalTitle: t.originalTitle || '',
      slug: t.slug || '',
      year: t.year != null ? String(t.year) : '',
      rating: t.rating && t.rating.value != null ? String(t.rating.value) : (typeof t.rating === 'number' ? String(t.rating) : ''),
      duration: t.duration != null ? String(t.duration) : '',
      imdbId: t.imdbId || '',
      genres: namesToCsv(t.genres),
      countries: namesToCsv(t.countries),
      studios: namesToCsv(t.productionCompanies || t.studios),
      cast: namesToCsv(t.cast),
      trailer: (t.trailer && (t.trailer.embedUrl || t.trailer.youtubeId)) || '',
      synopsis: t.synopsis || '',
      poster: (t.images && t.images.poster) || '',
      hero: (t.images && t.images.hero) || '',
      url: t.url || '',
      servers: Array.isArray(t.servers) ? t.servers.map(function(sv) {
        return {
          name: sv.name || 'Servidor',
          url: sv.url || '',
          language: (sv.language || 'LAT').toUpperCase(),
          kind: sv.kind === 'download' ? 'download' : 'stream'
        };
      }) : [],
      seasons: seasons
    };
  }

  function draftToApiPayload(d) {
    var payload = {
      type: d.type,
      source: d.source || undefined,
      externalId: d.externalId || undefined,
      accessTier: d.accessTier || undefined,
      title: d.title.trim(),
      originalTitle: d.originalTitle.trim() || null,
      slug: d.slug.trim() || slugify(d.title),
      year: d.year !== '' ? Number(d.year) : null,
      rating: d.rating !== '' ? Number(d.rating) : null,
      duration: d.duration !== '' ? Number(d.duration) : null,
      imdbId: d.imdbId.trim() || null,
      genres: d.genres.split(',').map(function(x) { return x.trim(); }).filter(Boolean),
      countries: d.countries.split(',').map(function(x) { return x.trim(); }).filter(Boolean),
      productionCompanies: d.studios.split(',').map(function(x) { return x.trim(); }).filter(Boolean),
      cast: d.cast.split(',').map(function(x) { return x.trim(); }).filter(Boolean),
      trailer: d.trailer.trim() || null,
      synopsis: d.synopsis.trim() || null,
      images: {
        poster: d.poster.trim() || null,
        hero: d.hero.trim() || d.poster.trim() || null,
        thumbnail: d.poster.trim() || null
      },
      url: d.url.trim() || null
    };

    if (d.type === 'movie') {
      payload.servers = (d.servers || [])
        .filter(function(s) { return s && s.url && s.url.trim(); })
        .map(function(s, idx) {
          return {
            name: (s.name || '').trim() || hostToServerName(s.url),
            url: s.url.trim(),
            language: (s.language || 'LAT').toUpperCase(),
            kind: s.kind === 'download' ? 'download' : 'stream',
            order: idx + 1
          };
        });
      payload.seasons = [];
    } else {
      payload.servers = [];
      payload.seasons = (d.seasons || []).map(function(s) {
        var seasonObj = {
          number: Number(s.number) || 1,
          episodes: (s.episodes || []).map(function(ep) {
            var epObj = {
              season: Number(s.number) || 1,
              number: Number(ep.number) || 1,
              title: (ep.title || '').trim() || ('Episodio ' + ep.number),
              description: (ep.description || '').trim() || null,
              image: (ep.image || '').trim() || null,
              duration: ep.duration !== '' && ep.duration != null ? Number(ep.duration) : null,
              premiere: Boolean(ep.premiere),
              imdbId: (ep.imdbId || '').trim() || null,
              servers: (ep.servers || [])
                .filter(function(sv) { return sv && sv.url && sv.url.trim(); })
                .map(function(sv, idx) {
                  return {
                    name: (sv.name || '').trim() || hostToServerName(sv.url),
                    url: sv.url.trim(),
                    language: (sv.language || 'LAT').toUpperCase(),
                    kind: sv.kind === 'download' ? 'download' : 'stream',
                    order: idx + 1
                  };
                })
            };
            if (ep.externalId) epObj.externalId = ep.externalId;
            return epObj;
          })
        };
        if (s.title && String(s.title).trim()) seasonObj.title = String(s.title).trim();
        return seasonObj;
      });
    }
    return payload;
  }

  function openEditorCreate(defaultType) {
    state.editor.mode = 'create';
    state.editor.targetType = null;
    state.editor.targetSlug = null;
    state.editor.tab = 'general';
    state.editor.slugAuto = true;
    state.editor.openEpisodeKey = '';
    state.editor.openSeasons = { 0: true };
    state.editor.draft = emptyDraft(defaultType || 'movie');
    showEditorNotice('', '');
    setView('editor');
    hydrateEditorFields();
    setEditorTab('general');
    if (el('edTitle')) el('edTitle').focus();
  }

  function openEditorEdit(type, slug) {
    showEditorNotice('', '');
    setView('editor');
    el('edHeading').textContent = 'Cargando ficha…';
    el('edSub').textContent = 'Obteniendo /api/title/' + type + '/' + slug;
    api('/api/title/' + encodeURIComponent(type) + '/' + encodeURIComponent(slug), { method: 'GET' })
      .then(parseJsonResponse)
      .then(function(title) {
        state.editor.mode = 'edit';
        state.editor.targetType = title.type;
        state.editor.targetSlug = title.slug;
        state.editor.slugAuto = false;
        state.editor.openEpisodeKey = '';
        state.editor.openSeasons = { 0: true };
        state.editor.draft = titleToDraft(title);
        hydrateEditorFields();
        setEditorTab('general');
      })
      .catch(function(err) {
        showEditorNotice('No se pudo cargar la ficha: ' + err.message, 'error');
      });
  }

  function openEditorDuplicate(type, slug) {
    showEditorNotice('', '');
    setView('editor');
    el('edHeading').textContent = 'Duplicando ficha…';
    api('/api/title/' + encodeURIComponent(type) + '/' + encodeURIComponent(slug), { method: 'GET' })
      .then(parseJsonResponse)
      .then(function(title) {
        var d = titleToDraft(title);
        d.title = d.title + ' (Copia)';
        d.slug = slugify(d.slug + '-copia');
        d.url = '';
        state.editor.mode = 'create';
        state.editor.targetType = null;
        state.editor.targetSlug = null;
        state.editor.slugAuto = false;
        state.editor.openEpisodeKey = '';
        state.editor.draft = d;
        hydrateEditorFields();
        setEditorTab('general');
        showToast('Ficha duplicada en modo creación — ajusta título/slug y guarda', 'ok');
      })
      .catch(function(err) {
        showEditorNotice('No se pudo duplicar la ficha: ' + err.message, 'error');
      });
  }

  function setEditorTab(tab) {
    state.editor.tab = tab;
    var tabs = document.querySelectorAll('[data-ed-tab]');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].setAttribute('aria-pressed', tabs[i].getAttribute('data-ed-tab') === tab ? 'true' : 'false');
    }
    el('edTabGeneral').hidden = tab !== 'general';
    el('edTabMedia').hidden = tab !== 'media';
    el('edTabJson').hidden = tab !== 'json';
    if (tab === 'json' && state.editor.draft) {
      el('edJsonTextarea').value = JSON.stringify(draftToApiPayload(state.editor.draft), null, 2);
    }
  }

  var edTabBtns = document.querySelectorAll('[data-ed-tab]');
  for (var et = 0; et < edTabBtns.length; et++) {
    edTabBtns[et].addEventListener('click', function() {
      setEditorTab(this.getAttribute('data-ed-tab'));
    });
  }

  function hydrateEditorFields() {
    var d = state.editor.draft;
    if (!d) return;

    var isEdit = state.editor.mode === 'edit';
    el('edHeading').textContent = isEdit ? ('Editando: ' + (d.title || state.editor.targetSlug)) : (d.type === 'series' ? 'Nueva serie' : 'Nueva película');
    el('edSub').textContent = isEdit
      ? ('Clave actual: ' + state.editor.targetType + ':' + state.editor.targetSlug + ' · Al guardar se actualiza D1 y su shard KV en milisegundos.')
      : 'Completa los campos o usa «Auto-completar desde URL» a la derecha. Todo se sincroniza en D1 + KV.';
    el('edDeleteBtn').hidden = !isEdit;
    el('edSaveBtn').textContent = isEdit ? 'Guardar cambios' : 'Publicar título';
    el('edSlugAuto').checked = state.editor.slugAuto;

    var typeButtons = document.querySelectorAll('[data-ed-type]');
    for (var i = 0; i < typeButtons.length; i++) {
      typeButtons[i].setAttribute('aria-pressed', typeButtons[i].getAttribute('data-ed-type') === d.type ? 'true' : 'false');
    }

    el('edTitle').value = d.title;
    el('edOriginalTitle').value = d.originalTitle;
    el('edSlug').value = d.slug;
    el('edYear').value = d.year;
    el('edRating').value = d.rating;
    el('edDuration').value = d.duration;
    el('edImdbId').value = d.imdbId;
    el('edGenres').value = d.genres;
    el('edSynopsis').value = d.synopsis;
    el('edCountries').value = d.countries;
    el('edStudios').value = d.studios;
    el('edCast').value = d.cast;
    el('edTrailer').value = d.trailer;
    el('edPoster').value = d.poster;
    el('edHero').value = d.hero;
    el('edUrl').value = d.url;

    el('edMovieSection').hidden = d.type !== 'movie';
    el('edSeriesSection').hidden = d.type !== 'series';

    renderMovieServersEditor();
    renderSeriesSeasonsEditor();
    renderEditorPreview();
  }

  function renderEditorPreview() {
    var d = state.editor.draft;
    if (!d) return;

    var titleText = d.title.trim() || 'Sin título';
    var typeLabel = d.type === 'series' ? 'Serie' : 'Película';
    var initial = titleText.slice(0, 2).toUpperCase();
    var frame = el('edPreviewFrame');
    if (d.poster && /^https?:\\/\\//i.test(d.poster.trim())) {
      frame.innerHTML =
        '<img src="' + esc(d.poster.trim()) + '" alt="Vista previa de portada" referrerpolicy="no-referrer" onerror="this.style.display=\\'none\\';this.nextElementSibling.style.display=\\'flex\\'">' +
        '<div class="media-card-fallback" style="display:none"><span class="media-card-fallback-code">' + esc(initial) + '</span><span>URL de imagen no cargada</span></div>';
    } else {
      frame.innerHTML = '<div class="media-card-fallback"><span class="media-card-fallback-code">' + esc(initial) + '</span><span>' + esc(typeLabel) + ' · 2:3</span></div>';
    }

    el('edPreviewTitle').textContent = titleText;
    var metaParts = [typeLabel, d.year ? d.year : 'Sin año'];
    var srcLbl = sourceLabel(d.source);
    if (srcLbl) metaParts.push(srcLbl);
    if (d.accessTier === 'free') metaParts.push('Gratis');
    else if (d.accessTier === 'premium') metaParts.push('Premium');
    if (d.slug) metaParts.push('/' + d.slug);
    el('edPreviewMeta').textContent = metaParts.join(' · ');
    el('edPreviewGenres').textContent = d.genres.trim() || 'Sin géneros asignados';
    el('edStatRating').textContent = d.rating !== '' ? Number(d.rating).toFixed(1) : '—';

    if (d.type === 'movie') {
      var srvCount = (d.servers || []).filter(function(s) { return s && s.url && s.url.trim(); }).length;
      el('edStatMediaA').textContent = fmtNum(srvCount);
      el('edStatMediaALbl').textContent = 'Servidores';
      el('edStatMediaB').textContent = d.duration ? (d.duration + 'm') : '—';
      el('edStatMediaBLbl').textContent = 'Duración';
      el('edMediaTabBtn').textContent = 'Servidores (' + srvCount + ')';
      el('edMovieServersTitle').textContent = 'Servidores de la película (' + d.servers.length + ')';
    } else {
      var seasonsCount = d.seasons.length;
      var epsCount = 0;
      var totalEpSrv = 0;
      for (var i = 0; i < d.seasons.length; i++) {
        var eps = d.seasons[i].episodes || [];
        epsCount += eps.length;
        for (var j = 0; j < eps.length; j++) {
          var epCount = (eps[j].servers || []).filter(function(sv) { return sv && sv.url && sv.url.trim(); }).length;
          totalEpSrv += epCount;
          var badge = document.querySelector('[data-ep-srv-badge="' + i + ':' + j + '"]');
          if (badge) badge.textContent = epCount + ' srv' + (eps[j].duration ? (' · ' + eps[j].duration + 'm') : '');
        }
      }
      el('edStatMediaA').textContent = fmtNum(epsCount);
      el('edStatMediaALbl').textContent = seasonsCount + (seasonsCount === 1 ? ' temp.' : ' temps.');
      el('edStatMediaB').textContent = fmtNum(totalEpSrv);
      el('edStatMediaBLbl').textContent = 'Servidores';
      el('edMediaTabBtn').textContent = 'Temporadas y Episodios (' + epsCount + ')';
      el('edSeriesTitle').textContent = 'Temporadas (' + seasonsCount + ') · ' + epsCount + ' episodios';
    }
  }

  /* ---- Inputs generales -> Draft ---- */
  function bindTextField(id, prop, extraFn) {
    var node = el(id);
    if (!node) return;
    node.addEventListener('input', function() {
      if (!state.editor.draft) return;
      state.editor.draft[prop] = this.value;
      if (extraFn) extraFn(this.value);
      renderEditorPreview();
    });
  }

  bindTextField('edTitle', 'title', function(val) {
    if (state.editor.slugAuto) {
      var s = slugify(val);
      state.editor.draft.slug = s;
      el('edSlug').value = s;
    }
    if (state.editor.mode === 'edit') {
      el('edHeading').textContent = 'Editando: ' + (val || state.editor.targetSlug);
    }
  });
  bindTextField('edOriginalTitle', 'originalTitle');
  bindTextField('edSlug', 'slug', function() {
    state.editor.slugAuto = false;
    el('edSlugAuto').checked = false;
  });
  bindTextField('edYear', 'year');
  bindTextField('edRating', 'rating');
  bindTextField('edDuration', 'duration');
  bindTextField('edImdbId', 'imdbId');
  bindTextField('edGenres', 'genres');
  bindTextField('edSynopsis', 'synopsis');
  bindTextField('edCountries', 'countries');
  bindTextField('edStudios', 'studios');
  bindTextField('edCast', 'cast');
  bindTextField('edTrailer', 'trailer');
  bindTextField('edPoster', 'poster');
  bindTextField('edHero', 'hero');
  bindTextField('edUrl', 'url');

  el('edSlugAuto').addEventListener('change', function() {
    state.editor.slugAuto = this.checked;
    if (this.checked && state.editor.draft) {
      var s = slugify(state.editor.draft.title);
      state.editor.draft.slug = s;
      el('edSlug').value = s;
      renderEditorPreview();
    }
  });

  var edTypeBtns = document.querySelectorAll('[data-ed-type]');
  for (var eti = 0; eti < edTypeBtns.length; eti++) {
    edTypeBtns[eti].addEventListener('click', function() {
      if (!state.editor.draft) return;
      var nextType = this.getAttribute('data-ed-type') === 'series' ? 'series' : 'movie';
      state.editor.draft.type = nextType;
      if (nextType === 'series' && state.editor.draft.seasons.length === 0) {
        state.editor.draft.seasons.push({ number: 1, episodes: [] });
      }
      hydrateEditorFields();
    });
  }

  el('edGenrePicks').addEventListener('click', function(e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-add-genre]') : null;
    if (!btn || !state.editor.draft) return;
    var g = btn.getAttribute('data-add-genre');
    var list = state.editor.draft.genres.split(',').map(function(x) { return x.trim(); }).filter(Boolean);
    var exists = list.some(function(x) { return x.toLowerCase() === g.toLowerCase(); });
    if (!exists) {
      list.push(g);
      state.editor.draft.genres = list.join(', ');
      el('edGenres').value = state.editor.draft.genres;
      renderEditorPreview();
    }
  });

  /* ---- Servidores de Película ---- */
  function renderServerRowHtml(srv, idx, scopeAttr) {
    var langs = ['LAT', 'ESP', 'SUB', 'VOSE', 'ENG', 'JAP'];
    var curLang = (srv.language || 'LAT').toUpperCase();
    if (langs.indexOf(curLang) === -1) langs.push(curLang);
    return '<div class="server-editor-row" ' + scopeAttr + ' data-srv-idx="' + idx + '">' +
      '<input class="input input-sm" type="text" data-srv-field="name" value="' + esc(srv.name || '') + '" placeholder="Nombre (ej. Filemoon)">' +
      '<input class="input input-sm mono" type="url" data-srv-field="url" value="' + esc(srv.url || '') + '" placeholder="https://…">' +
      '<select class="select select-sm" data-srv-field="language">' +
        langs.map(function(l) { return '<option value="' + esc(l) + '"' + (l === curLang ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join('') +
      '</select>' +
      '<select class="select select-sm" data-srv-field="kind">' +
        '<option value="stream"' + (srv.kind !== 'download' ? ' selected' : '') + '>Stream</option>' +
        '<option value="download"' + (srv.kind === 'download' ? ' selected' : '') + '>Descarga</option>' +
      '</select>' +
      '<div class="action-group">' +
        '<button type="button" class="btn btn-xs" data-srv-act="up" title="Subir">↑</button>' +
        '<button type="button" class="btn btn-xs" data-srv-act="down" title="Bajar">↓</button>' +
        '<button type="button" class="btn btn-danger btn-xs" data-srv-act="remove" title="Quitar">×</button>' +
      '</div>' +
    '</div>';
  }

  function renderMovieServersEditor() {
    var d = state.editor.draft;
    var box = el('edMovieServersList');
    if (!d || !box) return;
    if (!d.servers.length) {
      box.innerHTML = '<div class="notice">Sin servidores agregados todavía. Pulsa «+ Agregar servidor», usa «Pegado masivo» o descifra un enlace de embed69 arriba.</div>';
      return;
    }
    box.innerHTML = d.servers.map(function(srv, idx) {
      return renderServerRowHtml(srv, idx, 'data-movie-srv="1"');
    }).join('');
  }

  el('edAddMovieServerBtn').addEventListener('click', function() {
    if (!state.editor.draft) return;
    state.editor.draft.servers.push({ name: '', url: '', language: 'LAT', kind: 'stream' });
    renderMovieServersEditor();
    renderEditorPreview();
  });

  el('edMovieBulkToggleBtn').addEventListener('click', function() {
    el('edMovieBulkBox').hidden = !el('edMovieBulkBox').hidden;
  });

  el('edMovieBulkApplyBtn').addEventListener('click', function() {
    if (!state.editor.draft) return;
    var raw = el('edMovieBulkText').value || '';
    var lang = el('edMovieBulkLang').value || 'LAT';
    var kind = el('edMovieBulkKind').value === 'download' ? 'download' : 'stream';
    var lines = raw.split(/\\r?\\n/).map(function(l) { return l.trim(); }).filter(function(l) { return /^https?:\\/\\//i.test(l); });
    if (!lines.length) {
      showToast('Pega al menos una URL válida (http:// o https://)', 'warn');
      return;
    }
    var added = 0;
    for (var i = 0; i < lines.length; i++) {
      var u = lines[i];
      if (!state.editor.draft.servers.some(function(s) { return s.url === u; })) {
        state.editor.draft.servers.push({ name: hostToServerName(u), url: u, language: lang, kind: kind });
        added++;
      }
    }
    el('edMovieBulkText').value = '';
    el('edMovieBulkBox').hidden = true;
    renderMovieServersEditor();
    renderEditorPreview();
    showToast('Agregados ' + added + ' servidores', 'ok');
  });

  el('edMovieEmbedBtn').addEventListener('click', function() {
    var url = (el('edMovieEmbedUrl').value || '').trim();
    if (!url || !state.editor.draft) {
      showToast('Pega una URL de embed69.org/f/… primero', 'warn');
      return;
    }
    var btn = this;
    btn.disabled = true;
    btn.textContent = 'Descifrando…';
    api('/api/tools/resolve-embed', { method: 'POST', body: JSON.stringify({ url: url }) })
      .then(parseJsonResponse)
      .then(function(res) {
        if (res.notFound || !Array.isArray(res.servers) || !res.servers.length) {
          showToast('No se encontraron servidores disponibles en ese enlace', 'warn');
          return;
        }
        var added = 0;
        for (var i = 0; i < res.servers.length; i++) {
          var sv = res.servers[i];
          if (!state.editor.draft.servers.some(function(x) { return x.url === sv.url; })) {
            state.editor.draft.servers.push({
              name: sv.name || hostToServerName(sv.url),
              url: sv.url,
              language: (sv.language || 'LAT').toUpperCase(),
              kind: sv.kind === 'download' ? 'download' : 'stream'
            });
            added++;
          }
        }
        if (res.imdbId && !state.editor.draft.imdbId) {
          state.editor.draft.imdbId = res.imdbId;
          el('edImdbId').value = res.imdbId;
        }
        el('edMovieEmbedUrl').value = '';
        renderMovieServersEditor();
        renderEditorPreview();
        showToast('Descifrados y agregados ' + added + ' servidores reales', 'ok');
      })
      .catch(function(err) { showToast('Error al descifrar: ' + err.message, 'error'); })
      .finally(function() {
        btn.disabled = false;
        btn.textContent = 'Descifrar y agregar';
      });
  });

  function handleServerListInput(e, list) {
    var row = e.target && e.target.closest ? e.target.closest('.server-editor-row') : null;
    if (!row) return;
    var idx = Number(row.getAttribute('data-srv-idx'));
    var field = e.target.getAttribute('data-srv-field');
    if (!field || !list[idx]) return;
    list[idx][field] = e.target.value;
    if (field === 'url' && !list[idx].name && /^https?:\\/\\//i.test(e.target.value.trim())) {
      list[idx].name = hostToServerName(e.target.value.trim());
      var nameInp = row.querySelector('[data-srv-field="name"]');
      if (nameInp) nameInp.value = list[idx].name;
    }
    renderEditorPreview();
  }

  function handleServerListAction(e, list, reRender) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-srv-act]') : null;
    if (!btn) return;
    var row = btn.closest('.server-editor-row');
    if (!row) return;
    var idx = Number(row.getAttribute('data-srv-idx'));
    var act = btn.getAttribute('data-srv-act');
    if (act === 'remove') {
      list.splice(idx, 1);
    } else if (act === 'up' && idx > 0) {
      var tmpU = list[idx - 1];
      list[idx - 1] = list[idx];
      list[idx] = tmpU;
    } else if (act === 'down' && idx < list.length - 1) {
      var tmpD = list[idx + 1];
      list[idx + 1] = list[idx];
      list[idx] = tmpD;
    }
    reRender();
    renderEditorPreview();
  }

  el('edMovieServersList').addEventListener('input', function(e) {
    if (state.editor.draft) handleServerListInput(e, state.editor.draft.servers);
  });
  el('edMovieServersList').addEventListener('change', function(e) {
    if (state.editor.draft) handleServerListInput(e, state.editor.draft.servers);
  });
  el('edMovieServersList').addEventListener('click', function(e) {
    if (state.editor.draft) handleServerListAction(e, state.editor.draft.servers, renderMovieServersEditor);
  });

  /* ---- Temporadas y Episodios (Series) ---- */
  function renderSeriesSeasonsEditor() {
    var d = state.editor.draft;
    var box = el('edSeasonsList');
    if (!d || !box) return;
    if (!d.seasons.length) {
      box.innerHTML = '<div class="notice">Sin temporadas todavía. Pulsa «+ Nueva temporada» o «Generar lote».</div>';
      return;
    }

    box.innerHTML = d.seasons.map(function(season, sIdx) {
      var seasonOpen = Boolean(state.editor.openSeasons && state.editor.openSeasons[sIdx]);
      var bodySectionHtml = '';
      if (seasonOpen) {
        var epsHtml = season.episodes.length
          ? season.episodes.map(function(ep, eIdx) {
              var epKey = sIdx + ':' + eIdx;
              var isOpen = state.editor.openEpisodeKey === epKey;
              var srvCount = (ep.servers || []).filter(function(sv) { return sv && sv.url && sv.url.trim(); }).length;
              var bodyHtml = '';
              if (isOpen) {
                bodyHtml = '<div class="ep-editor-body">' +
                  '<div class="form-grid-3">' +
                    '<div class="field-group"><label class="field-label">Episodio #</label><input class="input input-sm mono" type="number" min="1" data-ep-field="number" data-s="' + sIdx + '" data-e="' + eIdx + '" value="' + esc(ep.number) + '"></div>' +
                    '<div class="field-group"><label class="field-label">Título del episodio</label><input class="input input-sm" type="text" data-ep-field="title" data-s="' + sIdx + '" data-e="' + eIdx + '" value="' + esc(ep.title) + '"></div>' +
                    '<div class="field-group"><label class="field-label">Duración (min)</label><input class="input input-sm mono" type="number" min="1" data-ep-field="duration" data-s="' + sIdx + '" data-e="' + eIdx + '" value="' + esc(ep.duration || '') + '" placeholder="45"></div>' +
                  '</div>' +
                  '<div class="form-grid-2">' +
                    '<div class="field-group"><label class="field-label">Imagen del episodio (URL)</label><input class="input input-sm" type="url" data-ep-field="image" data-s="' + sIdx + '" data-e="' + eIdx + '" value="' + esc(ep.image || '') + '" placeholder="Opcional"></div>' +
                    '<div class="field-group" style="justify-content:flex-end"><label class="check-inline" style="min-height:34px"><input type="checkbox" data-ep-field="premiere" data-s="' + sIdx + '" data-e="' + eIdx + '"' + (ep.premiere ? ' checked' : '') + '><span>Marcar como estreno</span></label></div>' +
                  '</div>' +
                  '<div class="field-group"><label class="field-label">Descripción</label><textarea class="textarea" rows="2" style="min-height:60px" data-ep-field="description" data-s="' + sIdx + '" data-e="' + eIdx + '">' + esc(ep.description || '') + '</textarea></div>' +
                  '<div class="tool-box">' +
                    '<p class="tool-box-title">Descifrar embed69 para S' + esc(season.number) + 'E' + esc(ep.number) + '</p>' +
                    '<div class="row">' +
                      '<input class="input input-sm" type="url" style="flex:1 1 200px" data-ep-embed-input="' + epKey + '" placeholder="https://embed69.org/f/tt…-1x01/">' +
                      '<button type="button" class="btn btn-primary btn-xs" data-ep-embed-btn="1" data-s="' + sIdx + '" data-e="' + eIdx + '">Descifrar</button>' +
                    '</div>' +
                  '</div>' +
                  '<div class="row-between">' +
                    '<span class="field-label">Servidores del episodio (' + ep.servers.length + ')</span>' +
                    '<button type="button" class="btn btn-xs" data-ep-add-srv="1" data-s="' + sIdx + '" data-e="' + eIdx + '">+ Agregar servidor</button>' +
                  '</div>' +
                  '<div class="server-editor-list" data-ep-srv-list="1" data-s="' + sIdx + '" data-e="' + eIdx + '">' +
                    (ep.servers.length
                      ? ep.servers.map(function(sv, svIdx) {
                          return renderServerRowHtml(sv, svIdx, 'data-s="' + sIdx + '" data-e="' + eIdx + '"');
                        }).join('')
                      : '<div class="notice">Sin servidores aún para este episodio.</div>') +
                  '</div>' +
                '</div>';
              }

              return '<div class="ep-editor-card">' +
                '<div class="ep-editor-head">' +
                  '<div><span class="mono" style="font-weight:600">E' + String(ep.number).padStart(2, '0') + '</span> <strong>' + esc(ep.title || ('Episodio ' + ep.number)) + '</strong>' +
                  '<span class="field-hint" data-ep-srv-badge="' + epKey + '" style="margin-left:8px">' + srvCount + ' srv' + (ep.duration ? (' · ' + ep.duration + 'm') : '') + '</span></div>' +
                  '<div class="action-group">' +
                    '<button type="button" class="btn btn-xs" data-ep-toggle="' + epKey + '">' + (isOpen ? 'Cerrar' : 'Editar / Servidores') + '</button>' +
                    '<button type="button" class="btn btn-danger btn-xs" data-ep-del="1" data-s="' + sIdx + '" data-e="' + eIdx + '">Eliminar</button>' +
                  '</div>' +
                '</div>' +
                bodyHtml +
              '</div>';
            }).join('')
          : '<div class="notice">Esta temporada no tiene episodios todavía. Pulsa «+ Episodio».</div>';
        bodySectionHtml = '<div class="season-editor-body">' + epsHtml + '</div>';
      }

      return '<div class="season-editor-card">' +
        '<div class="season-editor-head">' +
          '<div><strong>' + esc(formatSeasonHeading(season)) + '</strong> <span class="field-hint">· ' + season.episodes.length + ' episodios</span></div>' +
          '<div class="action-group">' +
            '<button type="button" class="btn btn-xs" data-season-toggle="' + sIdx + '">' + (seasonOpen ? 'Contraer' : 'Ver episodios') + '</button>' +
            '<button type="button" class="btn btn-primary btn-xs" data-season-add-ep="' + sIdx + '">+ Episodio</button>' +
            '<button type="button" class="btn btn-danger btn-xs" data-season-del="' + sIdx + '">Eliminar temporada</button>' +
          '</div>' +
        '</div>' +
        bodySectionHtml +
      '</div>';
    }).join('');
  }

  el('edAddSeasonBtn').addEventListener('click', function() {
    if (!state.editor.draft) return;
    var maxNum = 0;
    for (var i = 0; i < state.editor.draft.seasons.length; i++) {
      if (state.editor.draft.seasons[i].number > maxNum) maxNum = state.editor.draft.seasons[i].number;
    }
    var newIdx = state.editor.draft.seasons.length;
    state.editor.draft.seasons.push({ number: maxNum + 1, title: '', episodes: [] });
    state.editor.openSeasons[newIdx] = true;
    renderSeriesSeasonsEditor();
    renderEditorPreview();
  });

  el('edBatchEpToggleBtn').addEventListener('click', function() {
    el('edBatchEpBox').hidden = !el('edBatchEpBox').hidden;
  });

  el('edBatchApplyBtn').addEventListener('click', function() {
    if (!state.editor.draft) return;
    var sNum = Math.max(1, Math.floor(Number(el('edBatchSeason').value || 1)));
    var fromEp = Math.max(1, Math.floor(Number(el('edBatchFrom').value || 1)));
    var toEp = Math.max(fromEp, Math.min(fromEp + 199, Math.floor(Number(el('edBatchTo').value || fromEp))));
    var dur = el('edBatchDuration').value ? String(Math.floor(Number(el('edBatchDuration').value))) : '';

    var season = null;
    for (var i = 0; i < state.editor.draft.seasons.length; i++) {
      if (state.editor.draft.seasons[i].number === sNum) { season = state.editor.draft.seasons[i]; break; }
    }
    if (!season) {
      season = { number: sNum, episodes: [] };
      state.editor.draft.seasons.push(season);
      state.editor.draft.seasons.sort(function(a, b) { return a.number - b.number; });
    }
    var added = 0;
    for (var n = fromEp; n <= toEp; n++) {
      if (!season.episodes.some(function(e) { return e.number === n; })) {
        season.episodes.push({
          season: sNum,
          number: n,
          title: 'Episodio ' + n,
          description: '',
          image: '',
          duration: dur,
          premiere: false,
          imdbId: '',
          servers: []
        });
        added++;
      }
    }
    season.episodes.sort(function(a, b) { return a.number - b.number; });
    el('edBatchEpBox').hidden = true;
    renderSeriesSeasonsEditor();
    renderEditorPreview();
    showToast('Generados ' + added + ' episodios en Temporada ' + sNum, 'ok');
  });

  el('edSeasonsList').addEventListener('input', function(e) {
    if (!state.editor.draft) return;
    var target = e.target;
    if (target.hasAttribute('data-ep-field')) {
      var sIdx = Number(target.getAttribute('data-s'));
      var eIdx = Number(target.getAttribute('data-e'));
      var ep = state.editor.draft.seasons[sIdx] && state.editor.draft.seasons[sIdx].episodes[eIdx];
      if (!ep) return;
      var field = target.getAttribute('data-ep-field');
      if (field === 'premiere') ep.premiere = target.checked;
      else if (field === 'number') ep.number = Math.max(1, Math.floor(Number(target.value || 1)));
      else ep[field] = target.value;
      renderEditorPreview();
      return;
    }
    var srvList = target.closest && target.closest('[data-ep-srv-list]');
    if (srvList) {
      var sI = Number(srvList.getAttribute('data-s'));
      var eI = Number(srvList.getAttribute('data-e'));
      var epObj = state.editor.draft.seasons[sI] && state.editor.draft.seasons[sI].episodes[eI];
      if (epObj) handleServerListInput(e, epObj.servers);
    }
  });

  el('edSeasonsList').addEventListener('change', function(e) {
    if (!state.editor.draft) return;
    var target = e.target;
    if (target.hasAttribute('data-ep-field') && target.getAttribute('data-ep-field') === 'premiere') {
      var sIdx = Number(target.getAttribute('data-s'));
      var eIdx = Number(target.getAttribute('data-e'));
      var ep = state.editor.draft.seasons[sIdx] && state.editor.draft.seasons[sIdx].episodes[eIdx];
      if (ep) ep.premiere = target.checked;
      return;
    }
    var srvList = target.closest && target.closest('[data-ep-srv-list]');
    if (srvList) {
      var sI = Number(srvList.getAttribute('data-s'));
      var eI = Number(srvList.getAttribute('data-e'));
      var epObj = state.editor.draft.seasons[sI] && state.editor.draft.seasons[sI].episodes[eI];
      if (epObj) handleServerListInput(e, epObj.servers);
    }
  });

  el('edSeasonsList').addEventListener('click', function(e) {
    if (!state.editor.draft) return;
    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn) return;

    if (btn.hasAttribute('data-season-toggle')) {
      var st = Number(btn.getAttribute('data-season-toggle'));
      state.editor.openSeasons[st] = !state.editor.openSeasons[st];
      renderSeriesSeasonsEditor();
      return;
    }

    if (btn.hasAttribute('data-season-add-ep')) {
      var si = Number(btn.getAttribute('data-season-add-ep'));
      var season = state.editor.draft.seasons[si];
      if (!season) return;
      state.editor.openSeasons[si] = true;
      var maxE = 0;
      for (var i = 0; i < season.episodes.length; i++) {
        if (season.episodes[i].number > maxE) maxE = season.episodes[i].number;
      }
      var nextNum = maxE + 1;
      season.episodes.push({
        season: season.number,
        number: nextNum,
        title: 'Episodio ' + nextNum,
        description: '',
        image: '',
        duration: '',
        premiere: false,
        imdbId: '',
        servers: []
      });
      state.editor.openEpisodeKey = si + ':' + (season.episodes.length - 1);
      renderSeriesSeasonsEditor();
      renderEditorPreview();
      return;
    }

    if (btn.hasAttribute('data-season-del')) {
      var sDel = Number(btn.getAttribute('data-season-del'));
      state.editor.draft.seasons.splice(sDel, 1);
      state.editor.openEpisodeKey = '';
      renderSeriesSeasonsEditor();
      renderEditorPreview();
      return;
    }

    if (btn.hasAttribute('data-ep-toggle')) {
      var k = btn.getAttribute('data-ep-toggle');
      state.editor.openEpisodeKey = state.editor.openEpisodeKey === k ? '' : k;
      renderSeriesSeasonsEditor();
      return;
    }

    if (btn.hasAttribute('data-ep-del')) {
      var sD = Number(btn.getAttribute('data-s'));
      var eD = Number(btn.getAttribute('data-e'));
      if (state.editor.draft.seasons[sD]) {
        state.editor.draft.seasons[sD].episodes.splice(eD, 1);
        state.editor.openEpisodeKey = '';
        renderSeriesSeasonsEditor();
        renderEditorPreview();
      }
      return;
    }

    if (btn.hasAttribute('data-ep-add-srv')) {
      var sA = Number(btn.getAttribute('data-s'));
      var eA = Number(btn.getAttribute('data-e'));
      var epTarget = state.editor.draft.seasons[sA] && state.editor.draft.seasons[sA].episodes[eA];
      if (epTarget) {
        epTarget.servers.push({ name: '', url: '', language: 'LAT', kind: 'stream' });
        renderSeriesSeasonsEditor();
        renderEditorPreview();
      }
      return;
    }

    if (btn.hasAttribute('data-ep-embed-btn')) {
      var sE = Number(btn.getAttribute('data-s'));
      var eE = Number(btn.getAttribute('data-e'));
      var epEmb = state.editor.draft.seasons[sE] && state.editor.draft.seasons[sE].episodes[eE];
      var inp = el('edSeasonsList').querySelector('[data-ep-embed-input="' + sE + ':' + eE + '"]');
      var rawUrl = inp ? inp.value.trim() : '';
      if (!epEmb || !rawUrl) {
        showToast('Pega la URL de embed69 del episodio', 'warn');
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Descifrando…';
      api('/api/tools/resolve-embed', { method: 'POST', body: JSON.stringify({ url: rawUrl }) })
        .then(parseJsonResponse)
        .then(function(res) {
          if (res.notFound || !Array.isArray(res.servers) || !res.servers.length) {
            showToast('No se hallaron servidores en ese embed', 'warn');
            return;
          }
          var added = 0;
          for (var j = 0; j < res.servers.length; j++) {
            var sv = res.servers[j];
            if (!epEmb.servers.some(function(x) { return x.url === sv.url; })) {
              epEmb.servers.push({
                name: sv.name || hostToServerName(sv.url),
                url: sv.url,
                language: (sv.language || 'LAT').toUpperCase(),
                kind: sv.kind === 'download' ? 'download' : 'stream'
              });
              added++;
            }
          }
          renderSeriesSeasonsEditor();
          renderEditorPreview();
          showToast('Agregados ' + added + ' servidores reales al episodio', 'ok');
        })
        .catch(function(err) { showToast('Error: ' + err.message, 'error'); })
        .finally(function() {
          btn.disabled = false;
          btn.textContent = 'Descifrar';
        });
      return;
    }

    if (btn.hasAttribute('data-srv-act')) {
      var listWrap = btn.closest('[data-ep-srv-list]');
      if (listWrap) {
        var sS = Number(listWrap.getAttribute('data-s'));
        var eS = Number(listWrap.getAttribute('data-e'));
        var epS = state.editor.draft.seasons[sS] && state.editor.draft.seasons[sS].episodes[eS];
        if (epS) handleServerListAction(e, epS.servers, renderSeriesSeasonsEditor);
      }
    }
  });

  /* ---- Herramienta Auto-completar desde URL (Pelisplushd + ViX) ---- */
  el('edImportUrlBtn').addEventListener('click', function() {
    var url = (el('edImportUrlInput').value || '').trim();
    if (!url) {
      showToast('Pega una URL de vix.com/es-es/detail/… o pelisplushd.bz/…', 'warn');
      return;
    }
    var btn = this;
    btn.disabled = true;
    btn.textContent = 'Extrayendo ficha…';
    showEditorNotice('', '');
    api('/api/tools/import-url', { method: 'POST', body: JSON.stringify({ url: url }) })
      .then(parseJsonResponse)
      .then(function(res) {
        if (!res || !res.title) throw new Error('Respuesta incompleta');
        state.editor.draft = titleToDraft(res.title);
        state.editor.slugAuto = false;
        hydrateEditorFields();
        var srcName = sourceLabel(res.title.source) || 'origen';
        var extra = res.title.type === 'series' && res.title.episodesCount
          ? (' (' + fmtNum(res.title.episodesCount) + ' episodios)')
          : '';
        showToast('Ficha de ' + srcName + ' importada al editor' + extra, 'ok');
      })
      .catch(function(err) {
        showEditorNotice('No se pudo importar desde la URL: ' + err.message, 'error');
      })
      .finally(function() {
        btn.disabled = false;
        btn.textContent = 'Importar metadatos';
      });
  });

  /* ---- Tab JSON bidireccional ---- */
  el('edCopyJsonBtn').addEventListener('click', function() {
    copyText(el('edJsonTextarea').value, this);
  });

  el('edApplyJsonBtn').addEventListener('click', function() {
    try {
      var parsed = JSON.parse(el('edJsonTextarea').value);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Debe ser un objeto JSON.');
      }
      state.editor.draft = titleToDraft(parsed);
      state.editor.slugAuto = false;
      hydrateEditorFields();
      showToast('JSON aplicado al formulario correctamente', 'ok');
      setEditorTab('general');
    } catch (err) {
      showEditorNotice('JSON inválido: ' + err.message, 'error');
    }
  });

  /* ---- Guardar / Eliminar desde Editor Studio ---- */
  function saveEditor(createAnother) {
    if (!state.editor.draft || state.editor.saving) return;
    if (state.editor.tab === 'json') {
      try {
        var parsedJson = JSON.parse(el('edJsonTextarea').value);
        state.editor.draft = titleToDraft(parsedJson);
      } catch (err) {
        showEditorNotice('Corrige el JSON antes de guardar: ' + err.message, 'error');
        return;
      }
    }

    var d = state.editor.draft;
    if (!d.title.trim()) {
      showEditorNotice('El título principal es obligatorio.', 'error');
      setEditorTab('general');
      el('edTitle').focus();
      return;
    }

    var payload = draftToApiPayload(d);
    var isEdit = state.editor.mode === 'edit' && state.editor.targetType && state.editor.targetSlug;
    var endpoint = isEdit
      ? ('/api/title/' + encodeURIComponent(state.editor.targetType) + '/' + encodeURIComponent(state.editor.targetSlug))
      : '/api/titles';
    var method = isEdit ? 'PUT' : 'POST';

    state.editor.saving = true;
    el('edSaveBtn').disabled = true;
    el('edSaveNewBtn').disabled = true;
    showEditorNotice('', '');

    api(endpoint, { method: method, body: JSON.stringify(payload) })
      .then(parseJsonResponse)
      .then(function(res) {
        var saved = res.title;
        showToast(isEdit ? ('Guardado: ' + saved.title) : ('Publicado: ' + saved.title), 'ok');
        loadStatus();
        loadGenres();
        hydrateDynamicEndpoints();
        if (createAnother) {
          openEditorCreate(saved.type);
        } else {
          state.editor.mode = 'edit';
          state.editor.targetType = saved.type;
          state.editor.targetSlug = saved.slug;
          state.editor.slugAuto = false;
          state.editor.draft = titleToDraft(saved);
          hydrateEditorFields();
          showEditorNotice('Cambios publicados en D1 y KV (' + saved.type + ':' + saved.slug + ').', 'ok');
        }
      })
      .catch(function(err) {
        showEditorNotice(err.message, 'error');
        showToast(err.message, 'error');
      })
      .finally(function() {
        state.editor.saving = false;
        el('edSaveBtn').disabled = false;
        el('edSaveNewBtn').disabled = false;
      });
  }

  el('edSaveBtn').addEventListener('click', function() { saveEditor(false); });
  el('edSaveNewBtn').addEventListener('click', function() { saveEditor(true); });
  el('edCancelBtn').addEventListener('click', function() { setView('explorer'); });
  el('edDeleteBtn').addEventListener('click', function() {
    if (state.editor.mode === 'edit' && state.editor.targetType && state.editor.targetSlug) {
      confirmAndDeleteTitle(state.editor.targetType, state.editor.targetSlug, state.editor.draft ? state.editor.draft.title : state.editor.targetSlug);
    }
  });

  /* ---- Inspector de ficha (Modal) ---- */
  function openTitleDetail(type, slug) {
    el('detailModal').hidden = false;
    el('modalTitle').textContent = 'Cargando ficha…';
    el('modalMeta').textContent = '';
    el('modalBody').innerHTML = '<div class="notice">Consultando /api/title/' + esc(type) + '/' + esc(slug) + '…</div>';
    state.detail.data = null;
    state.detail.tab = 'structured';
    state.detail.langFilter = '';
    state.detail.kindFilter = '';
    state.detail.openEpisodes = {};
    state.detail.loadingEpisodes = {};
    el('tabStructuredBtn').setAttribute('aria-pressed', 'true');
    el('tabJsonBtn').setAttribute('aria-pressed', 'false');

    api('/api/title/' + encodeURIComponent(type) + '/' + encodeURIComponent(slug), { method: 'GET' })
      .then(parseJsonResponse)
      .then(function(title) {
        state.detail.data = title;
        renderTitleDetail();
      })
      .catch(function(err) {
        el('modalTitle').textContent = 'Error al cargar ficha';
        el('modalBody').innerHTML = '<div class="notice notice-error">' + esc(err.message) + '</div>';
      });
  }

  el('modalEditBtn').addEventListener('click', function() {
    if (!state.detail.data) return;
    var t = state.detail.data;
    closeModal();
    openEditorEdit(t.type, t.slug);
  });

  function isWrapperUrl(u) {
    return typeof u === 'string' && /(?:^|\\.)(?:embed69|xupalace)\\.[a-z]{2,}/i.test(u);
  }

  function renderServersTable(servers, langFilter, kindFilter) {
    var list = (Array.isArray(servers) ? servers : []).filter(function(s) {
      if (langFilter && String(s.language || '').toUpperCase() !== langFilter) return false;
      if (kindFilter && (s.kind || 'stream') !== kindFilter) return false;
      return true;
    });
    if (!list.length) return '<div class="notice">No hay servidores reales para este filtro.</div>';
    return '<div class="table-wrap"><table><thead><tr><th>Servidor</th><th>Idioma</th><th>Tipo</th><th>URL directa</th><th class="col-actions">Acción</th></tr></thead><tbody>' +
      list.map(function(s) {
        var isDl = s.kind === 'download';
        var langCode = s.language ? String(s.language).toUpperCase() : '—';
        var langTitle = s.languageLabel || langCode;
        var hostText = s.host || '';
        return '<tr>' +
          '<td><strong>' + esc(s.name || 'Servidor') + '</strong>' + (hostText ? '<span class="srv-host">' + esc(hostText) + '</span>' : '') + '</td>' +
          '<td><span class="srv-lang" title="' + esc(langTitle) + '">' + esc(langCode) + '</span></td>' +
          '<td><span class="' + (isDl ? 'srv-kind-download' : 'srv-kind-stream') + '">' + (isDl ? 'Descarga' : 'Stream') + '</span></td>' +
          '<td class="srv-url-cell"><a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.url) + '</a></td>' +
          '<td class="col-actions"><button type="button" class="btn btn-xs" data-copy-url="' + esc(s.url) + '">Copiar</button></td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';
  }

  function loadEpisodeServers(seasonNum, epNum, forceRefresh) {
    var t = state.detail.data;
    if (!t || t.type !== 'series') return;
    var key = seasonNum + 'x' + epNum;
    state.detail.openEpisodes[key] = true;
    state.detail.loadingEpisodes[key] = true;
    renderTitleDetail();

    var qs = forceRefresh ? '?refresh=1' : '';
    api('/api/episode/' + encodeURIComponent(t.slug) + '/' + encodeURIComponent(seasonNum) + '/' + encodeURIComponent(epNum) + qs, { method: 'GET' })
      .then(parseJsonResponse)
      .then(function(epData) {
        if (state.detail.data && state.detail.data.slug === t.slug) {
          var seasons = state.detail.data.seasons || [];
          for (var i = 0; i < seasons.length; i++) {
            if (seasons[i].number === seasonNum) {
              var eps = seasons[i].episodes || [];
              for (var j = 0; j < eps.length; j++) {
                if (eps[j].number === epNum) {
                  eps[j].servers = Array.isArray(epData.servers) ? epData.servers : [];
                  if (epData.title) eps[j].title = epData.title;
                  if (epData.duration) eps[j].duration = epData.duration;
                  if (epData.imdbId) {
                    eps[j].imdbId = epData.imdbId;
                    if (!state.detail.data.imdbId) state.detail.data.imdbId = epData.imdbId;
                  }
                }
              }
            }
          }
        }
      })
      .catch(function(err) { state.detail.loadingEpisodes[key] = 'error:' + err.message; })
      .finally(function() {
        if (state.detail.loadingEpisodes[key] === true) delete state.detail.loadingEpisodes[key];
        renderTitleDetail();
      });
  }

  function refreshMovieServers(forceRefresh) {
    var t = state.detail.data;
    if (!t || t.type !== 'movie') return;
    var btn = el('resolveMovieServersBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Resolviendo…'; }
    var qs = forceRefresh ? '?refresh=1' : '';
    api('/api/title/movie/' + encodeURIComponent(t.slug) + '/servers' + qs, { method: 'GET' })
      .then(parseJsonResponse)
      .then(function(res) {
        if (state.detail.data && state.detail.data.slug === t.slug) {
          state.detail.data.servers = Array.isArray(res.servers) ? res.servers : [];
          if (res.imdbId) state.detail.data.imdbId = res.imdbId;
          renderTitleDetail();
        }
      })
      .catch(function() {
        if (btn) { btn.disabled = false; btn.textContent = 'Resolver en vivo'; }
      });
  }

  function renderTitleDetail() {
    var t = state.detail.data;
    if (!t) return;
    el('modalTitle').textContent = t.title || t.slug;
    var parts = [
      t.type === 'series' ? 'Serie' : 'Película',
      t.year ? String(t.year) : 'Sin año',
      t.rating && t.rating.value != null ? ('Rating ' + t.rating.value + '/10') : 'Sin rating'
    ];
    var detSrc = sourceLabel(t.source);
    if (detSrc) parts.push(detSrc + (t.accessTier === 'free' ? ' Gratis' : t.accessTier === 'premium' ? ' Premium' : ''));
    if (t.id != null) parts.push('ID ' + t.id);
    if (t.imdbId) parts.push(t.imdbId);
    el('modalMeta').innerHTML = parts.map(function(p) { return '<span>' + esc(p) + '</span>'; }).join('<span aria-hidden="true">·</span>');

    if (state.detail.tab === 'json') {
      el('modalBody').innerHTML =
        '<div class="row" style="justify-content:flex-end"><button type="button" class="btn btn-sm" id="copyDetailJsonBtn">Copiar JSON</button></div>' +
        '<pre class="code-box" style="max-height:58vh">' + esc(JSON.stringify(t, null, 2)) + '</pre>';
      var cbtn = el('copyDetailJsonBtn');
      if (cbtn) cbtn.addEventListener('click', function() { copyText(JSON.stringify(t, null, 2), cbtn); });
      return;
    }

    var imgUrl = (t.images && (t.images.poster || t.images.hero)) || '';
    var posterHtml = imgUrl
      ? '<img class="detail-poster" src="' + esc(imgUrl) + '" alt="Portada de ' + esc(t.title) + '" referrerpolicy="no-referrer" onerror="this.style.display=\\'none\\';this.nextElementSibling.style.display=\\'flex\\'">' +
        '<div class="detail-poster-fallback" style="display:none">Sin portada</div>'
      : '<div class="detail-poster-fallback">Sin portada</div>';

    var genres = namesToCsv(t.genres).replace(/, /g, ' · ') || '—';
    var studios = namesToCsv(t.productionCompanies || t.studios) || '—';
    var cast = (t.cast || []).slice(0, 8).map(function(c) { return typeof c === 'string' ? c : c.name; }).filter(Boolean).join(', ') || '—';
    var countries = namesToCsv(t.countries) || '—';

    var serversHtml = '';
    if (t.type === 'movie') {
      var movieServers = Array.isArray(t.servers) ? t.servers : [];
      var langs = [];
      for (var li = 0; li < movieServers.length; li++) {
        var code = movieServers[li].language ? String(movieServers[li].language).toUpperCase() : '';
        if (code && langs.indexOf(code) === -1) langs.push(code);
      }
      var hasUnresolved = movieServers.length === 0 || movieServers.some(function(s) { return isWrapperUrl(s.url); });
      var langControls = langs.length > 1
        ? '<div class="segmented" role="group" aria-label="Filtrar idioma">' +
            '<button type="button" class="seg-btn" data-srv-lang="" aria-pressed="' + (state.detail.langFilter === '' ? 'true' : 'false') + '">Todos</button>' +
            langs.map(function(l) {
              return '<button type="button" class="seg-btn" data-srv-lang="' + esc(l) + '" aria-pressed="' + (state.detail.langFilter === l ? 'true' : 'false') + '">' + esc(l) + '</button>';
            }).join('') +
          '</div>'
        : '';
      var kindControls = movieServers.some(function(s) { return s.kind === 'download'; })
        ? '<div class="segmented" role="group" aria-label="Filtrar tipo">' +
            '<button type="button" class="seg-btn" data-srv-kind="" aria-pressed="' + (state.detail.kindFilter === '' ? 'true' : 'false') + '">Todos</button>' +
            '<button type="button" class="seg-btn" data-srv-kind="stream" aria-pressed="' + (state.detail.kindFilter === 'stream' ? 'true' : 'false') + '">Stream</button>' +
            '<button type="button" class="seg-btn" data-srv-kind="download" aria-pressed="' + (state.detail.kindFilter === 'download' ? 'true' : 'false') + '">Descarga</button>' +
          '</div>'
        : '';

      serversHtml = '<div>' +
        '<div class="srv-toolbar">' +
          '<h3 class="panel-title">Servidores reales (' + movieServers.length + ')</h3>' +
          '<div class="row">' +
            langControls + kindControls +
            '<button type="button" class="btn btn-sm" id="resolveMovieServersBtn" data-resolve-movie="' + (hasUnresolved ? '0' : '1') + '">' + (hasUnresolved ? 'Resolver servidores' : 'Actualizar') + '</button>' +
          '</div>' +
        '</div>' +
        renderServersTable(movieServers, state.detail.langFilter, state.detail.kindFilter) +
      '</div>';
    }

    var seasonsHtml = '';
    if (Array.isArray(t.seasons) && t.seasons.length > 0) {
      seasonsHtml = '<div><h3 class="panel-title" style="margin-bottom:8px">Temporadas y episodios (' + t.seasons.length + ' · ' + fmtNum(t.episodesCount) + ' episodios)</h3>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        t.seasons.map(function(s, idx) {
          return '<details class="season-block"' + (idx === 0 ? ' open' : '') + '>' +
            '<summary>' + esc(formatSeasonHeading(s)) + ' · ' + s.episodes.length + ' episodios</summary>' +
            '<div class="ep-list">' +
            s.episodes.map(function(ep) {
              var epKey = ep.season + 'x' + ep.number;
              var epServers = Array.isArray(ep.servers) ? ep.servers : [];
              var srvCount = epServers.length;
              var needsResolve = srvCount === 0 || epServers.some(function(sv) { return isWrapperUrl(sv.url); });
              var isOpen = Boolean(state.detail.openEpisodes[epKey]);
              var loadState = state.detail.loadingEpisodes[epKey];
              var btnLabel = loadState === true
                ? 'Cargando…'
                : (isOpen ? 'Ocultar' : (needsResolve ? 'Cargar servidores' : ('Ver servidores (' + srvCount + ')')));
              var panelHtml = '';
              if (isOpen) {
                if (loadState === true) {
                  panelHtml = '<div class="ep-servers-box"><div class="notice">Descifrando servidores reales del episodio S' + ep.season + 'E' + ep.number + '…</div></div>';
                } else if (typeof loadState === 'string' && loadState.indexOf('error:') === 0) {
                  panelHtml = '<div class="ep-servers-box"><div class="notice notice-error">' + esc(loadState.slice(6)) + '</div></div>';
                } else {
                  panelHtml = '<div class="ep-servers-box">' + renderServersTable(epServers, '', '') + '</div>';
                }
              }
              return '<div class="ep-item">' +
                '<div class="ep-row">' +
                  '<span><span class="mono">E' + String(ep.number).padStart(2, '0') + '</span> ' + esc(ep.title || ('Episodio ' + ep.number)) + '</span>' +
                  '<span class="ep-meta">' +
                    '<span class="mono" style="color:var(--ink-muted)">' + (srvCount ? (srvCount + ' srv') : 'bajo demanda') + (ep.duration ? (' · ' + ep.duration + 'm') : '') + '</span>' +
                    '<button type="button" class="btn btn-xs" data-ep-season="' + esc(ep.season) + '" data-ep-num="' + esc(ep.number) + '" data-ep-needs="' + (needsResolve ? '1' : '0') + '"' + (loadState === true ? ' disabled' : '') + '>' + esc(btnLabel) + '</button>' +
                  '</span>' +
                '</div>' +
                panelHtml +
              '</div>';
            }).join('') +
            '</div></details>';
        }).join('') +
        '</div></div>';
    }

    el('modalBody').innerHTML =
      '<div class="detail-hero">' + posterHtml +
        '<div>' +
          (t.originalTitle ? '<p style="margin:0 0 8px;font-size:13px;color:var(--ink-muted)">Título original: ' + esc(t.originalTitle) + '</p>' : '') +
          '<p style="margin:0 0 12px;color:var(--ink-secondary)">' + esc(t.synopsis || 'Sin sinopsis disponible.') + '</p>' +
          '<div class="meta-line">' +
            (t.url ? '<a href="' + esc(t.url) + '" target="_blank" rel="noopener">Abrir origen</a><span aria-hidden="true">·</span>' : '') +
            '<a href="/api/title/' + encodeURIComponent(t.type) + '/' + encodeURIComponent(t.slug) + '/servers" target="_blank" rel="noopener">JSON servidores</a>' +
            (t.duration ? '<span aria-hidden="true">·</span><span class="tabular">' + esc(t.duration) + ' min</span>' : '') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="kv-grid">' +
        '<div><span class="kv-label">Géneros</span><span class="kv-val">' + esc(genres) + '</span></div>' +
        '<div><span class="kv-label">Estudios</span><span class="kv-val">' + esc(studios) + '</span></div>' +
        '<div><span class="kv-label">País</span><span class="kv-val">' + esc(countries) + '</span></div>' +
        '<div><span class="kv-label">Reparto</span><span class="kv-val">' + esc(cast) + '</span></div>' +
      '</div>' +
      serversHtml +
      seasonsHtml;
  }

  el('modalBody').addEventListener('click', function(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn) return;
    var copyUrl = btn.getAttribute('data-copy-url');
    if (copyUrl) { copyText(copyUrl, btn); return; }
    if (btn.hasAttribute('data-srv-lang')) { state.detail.langFilter = btn.getAttribute('data-srv-lang') || ''; renderTitleDetail(); return; }
    if (btn.hasAttribute('data-srv-kind')) { state.detail.kindFilter = btn.getAttribute('data-srv-kind') || ''; renderTitleDetail(); return; }
    if (btn.hasAttribute('data-resolve-movie')) { refreshMovieServers(btn.getAttribute('data-resolve-movie') === '1'); return; }
    if (btn.hasAttribute('data-ep-season')) {
      var s = Number(btn.getAttribute('data-ep-season'));
      var n = Number(btn.getAttribute('data-ep-num'));
      var needs = btn.getAttribute('data-ep-needs') === '1';
      var key = s + 'x' + n;
      if (state.detail.openEpisodes[key]) {
        delete state.detail.openEpisodes[key];
        delete state.detail.loadingEpisodes[key];
        renderTitleDetail();
      } else if (needs) {
        loadEpisodeServers(s, n, false);
      } else {
        state.detail.openEpisodes[key] = true;
        renderTitleDetail();
      }
    }
  });

  el('tabStructuredBtn').addEventListener('click', function() {
    state.detail.tab = 'structured';
    el('tabStructuredBtn').setAttribute('aria-pressed', 'true');
    el('tabJsonBtn').setAttribute('aria-pressed', 'false');
    renderTitleDetail();
  });

  el('tabJsonBtn').addEventListener('click', function() {
    state.detail.tab = 'json';
    el('tabStructuredBtn').setAttribute('aria-pressed', 'false');
    el('tabJsonBtn').setAttribute('aria-pressed', 'true');
    renderTitleDetail();
  });

  function closeModal() { el('detailModal').hidden = true; }
  el('closeModalBtn').addEventListener('click', closeModal);
  el('detailModal').addEventListener('click', function(e) { if (e.target === this) closeModal(); });

  /* ---- Explorador e Importador ViX (Modal) ---- */
  function showVixNotice(text, kind) {
    var box = el('vixNotice');
    if (!box) return;
    if (!text) {
      box.hidden = true;
      box.textContent = '';
      box.className = 'notice';
      return;
    }
    box.hidden = false;
    box.textContent = text;
    box.className = 'notice' + (kind === 'error' ? ' notice-error' : kind === 'ok' ? ' notice-ok' : kind === 'warn' ? ' notice-warn' : '');
  }

  function syncVixControls() {
    var typeButtons = document.querySelectorAll('[data-vix-type]');
    for (var i = 0; i < typeButtons.length; i++) {
      typeButtons[i].setAttribute('aria-pressed', typeButtons[i].getAttribute('data-vix-type') === state.vix.type ? 'true' : 'false');
    }
    var hubButtons = document.querySelectorAll('[data-vix-hub]');
    for (var j = 0; j < hubButtons.length; j++) {
      var active = state.vix.mode === 'browse' && hubButtons[j].getAttribute('data-vix-hub') === state.vix.hub;
      hubButtons[j].classList.toggle('is-active', active);
    }
  }

  function openVixModal() {
    el('vixModal').hidden = false;
    showVixNotice('', '');
    syncVixControls();
    if (!state.vix.loadedOnce) {
      loadVixBrowse(state.vix.hub);
    }
    if (el('vixSearchInput')) el('vixSearchInput').focus();
  }

  function closeVixModal() {
    el('vixModal').hidden = true;
  }

  function renderVixResults() {
    var grid = el('vixResultsGrid');
    var meta = el('vixResultsMeta');
    if (!grid) return;

    if (state.vix.loading) {
      meta.textContent = 'Consultando vix.com…';
      grid.innerHTML = '<div class="notice" style="grid-column:1/-1">Cargando títulos directamente desde ViX…</div>';
      return;
    }

    var items = state.vix.items || [];
    if (!items.length) {
      meta.textContent = '0 resultados';
      grid.innerHTML = '<div class="notice" style="grid-column:1/-1">No se encontraron títulos en ViX para esta consulta. Prueba con otro término o pega una URL directa arriba.</div>';
      return;
    }

    meta.textContent = fmtNum(items.length) + (items.length === 1 ? ' título encontrado' : ' títulos encontrados');
    grid.innerHTML = items.map(function(item) {
      var typeLabel = item.type === 'series' ? 'Serie' : 'Película';
      var tierLabel = item.accessTier === 'premium' ? 'ViX Premium' : 'ViX Gratis';
      var initial = (item.title || '?').slice(0, 2).toUpperCase();
      var posterHtml = item.poster
        ? '<img class="media-card-poster" src="' + esc(item.poster) + '" alt="Portada de ' + esc(item.title) + '" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.display=\\'none\\';this.nextElementSibling.style.display=\\'flex\\'">' +
          '<div class="media-card-fallback" style="display:none"><span class="media-card-fallback-code">' + esc(initial) + '</span><span>' + esc(typeLabel) + '</span></div>'
        : '<div class="media-card-fallback"><span class="media-card-fallback-code">' + esc(initial) + '</span><span>' + esc(typeLabel) + '</span></div>';

      var metaBits = [typeLabel];
      if (item.year) metaBits.push(String(item.year));
      metaBits.push(tierLabel);
      var isImported = Boolean(state.vix.imported[item.url]);

      return '<article class="vix-card">' +
        '<div class="vix-card-poster-wrap">' + posterHtml + '</div>' +
        '<div class="vix-card-body">' +
          '<div class="vix-card-title" title="' + esc(item.title) + '">' + esc(item.title) + '</div>' +
          '<div class="vix-card-meta">' + esc(metaBits.join(' · ')) + '</div>' +
          '<div class="vix-card-actions">' +
            '<button type="button" class="btn btn-xs" data-vix-edit-url="' + esc(item.url) + '">Editar</button>' +
            '<button type="button" class="btn ' + (isImported ? '' : 'btn-primary ') + 'btn-xs" data-vix-save-url="' + esc(item.url) + '">' + (isImported ? 'Importado' : '+ Catálogo') + '</button>' +
          '</div>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  function loadVixBrowse(hub) {
    state.vix.mode = 'browse';
    state.vix.hub = hub || '/ondemand';
    state.vix.loading = true;
    state.vix.loadedOnce = true;
    showVixNotice('', '');
    syncVixControls();
    renderVixResults();

    var params = new URLSearchParams();
    params.set('hub', state.vix.hub);
    params.set('limit', '30');
    if (state.vix.type) params.set('type', state.vix.type);

    api('/api/tools/vix/browse?' + params.toString(), { method: 'GET' })
      .then(parseJsonResponse)
      .then(function(res) {
        state.vix.items = Array.isArray(res.items) ? res.items : [];
      })
      .catch(function(err) {
        state.vix.items = [];
        showVixNotice(err.message, 'error');
      })
      .finally(function() {
        state.vix.loading = false;
        renderVixResults();
      });
  }

  function loadVixSearch(q) {
    var clean = String(q || '').trim();
    if (!clean) {
      loadVixBrowse(state.vix.hub);
      return;
    }
    state.vix.mode = 'search';
    state.vix.q = clean;
    state.vix.loading = true;
    state.vix.loadedOnce = true;
    showVixNotice('', '');
    syncVixControls();
    renderVixResults();

    var params = new URLSearchParams();
    params.set('q', clean);
    params.set('limit', '24');
    if (state.vix.type) params.set('type', state.vix.type);

    api('/api/tools/vix/search?' + params.toString(), { method: 'GET' })
      .then(parseJsonResponse)
      .then(function(res) {
        state.vix.items = Array.isArray(res.items) ? res.items : [];
      })
      .catch(function(err) {
        state.vix.items = [];
        showVixNotice(err.message, 'error');
      })
      .finally(function() {
        state.vix.loading = false;
        renderVixResults();
      });
  }

  function importVixUrl(rawUrl, saveNow, triggerBtn) {
    var url = String(rawUrl || '').trim();
    if (!url) {
      showVixNotice('Pega una URL de ViX primero (ej. https://vix.com/es-es/detail/series-502).', 'warn');
      return;
    }
    var origText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = saveNow ? 'Importando…' : 'Extrayendo…';
    }
    showVixNotice('', '');

    api('/api/tools/vix/import', {
      method: 'POST',
      body: JSON.stringify({ url: url, save: Boolean(saveNow) })
    })
      .then(parseJsonResponse)
      .then(function(res) {
        if (!res || !res.title) throw new Error('Respuesta incompleta de ViX.');
        var t = res.title;
        if (saveNow) {
          state.vix.imported[url] = true;
          var summary = t.type === 'series'
            ? (fmtNum(t.seasonsCount || 0) + ' temp., ' + fmtNum(t.episodesCount || 0) + ' episodios')
            : (fmtNum((t.servers && t.servers.length) || 0) + ' servidor ViX');
          showVixNotice('Guardado en catálogo: ' + t.title + ' (' + summary + ').', 'ok');
          showToast('Importado desde ViX: ' + t.title, 'ok');
          loadStatus();
          loadGenres();
          hydrateDynamicEndpoints();
          if (state.view === 'explorer') loadExplorer();
          renderVixResults();
        } else {
          state.editor.mode = 'create';
          state.editor.targetType = null;
          state.editor.targetSlug = null;
          state.editor.slugAuto = false;
          state.editor.openEpisodeKey = '';
          state.editor.draft = titleToDraft(t);
          closeVixModal();
          setView('editor');
          hydrateEditorFields();
          setEditorTab('general');
          showToast('Cargado desde ViX en Editor Studio: ' + t.title, 'ok');
        }
      })
      .catch(function(err) {
        showVixNotice('Error al importar de ViX: ' + err.message, 'error');
        showToast(err.message, 'error');
      })
      .finally(function() {
        if (triggerBtn) {
          var isCardBtn = triggerBtn.hasAttribute('data-vix-save-url');
          triggerBtn.disabled = false;
          triggerBtn.textContent = (isCardBtn && saveNow && state.vix.imported[url]) ? 'Importado' : origText;
        }
      });
  }

  el('closeVixModalBtn').addEventListener('click', closeVixModal);
  el('vixModal').addEventListener('click', function(e) { if (e.target === this) closeVixModal(); });

  el('vixDirectEditBtn').addEventListener('click', function() {
    importVixUrl(el('vixDirectUrlInput').value, false, this);
  });
  el('vixDirectSaveBtn').addEventListener('click', function() {
    importVixUrl(el('vixDirectUrlInput').value, true, this);
  });
  el('vixDirectUrlInput').addEventListener('keydown', function(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      importVixUrl(this.value, true, el('vixDirectSaveBtn'));
    }
  });

  el('vixSearchBtn').addEventListener('click', function() {
    loadVixSearch(el('vixSearchInput').value);
  });
  el('vixSearchInput').addEventListener('keydown', function(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      loadVixSearch(this.value);
    }
  });

  var vixTypeBtns = document.querySelectorAll('[data-vix-type]');
  for (var vt = 0; vt < vixTypeBtns.length; vt++) {
    vixTypeBtns[vt].addEventListener('click', function() {
      state.vix.type = this.getAttribute('data-vix-type') || '';
      syncVixControls();
      if (state.vix.mode === 'search' && state.vix.q) loadVixSearch(state.vix.q);
      else loadVixBrowse(state.vix.hub);
    });
  }

  var vixHubBtns = document.querySelectorAll('[data-vix-hub]');
  for (var vh = 0; vh < vixHubBtns.length; vh++) {
    vixHubBtns[vh].addEventListener('click', function() {
      el('vixSearchInput').value = '';
      state.vix.q = '';
      loadVixBrowse(this.getAttribute('data-vix-hub') || '/ondemand');
    });
  }

  el('vixResultsGrid').addEventListener('click', function(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn) return;
    var editUrl = btn.getAttribute('data-vix-edit-url');
    if (editUrl) {
      importVixUrl(editUrl, false, btn);
      return;
    }
    var saveUrl = btn.getAttribute('data-vix-save-url');
    if (saveUrl) {
      importVixUrl(saveUrl, true, btn);
    }
  });

  /* ---- Atajos de teclado globales ---- */
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      if (!el('confirmModal').hidden) { closeConfirm(false); return; }
      if (!el('vixModal').hidden) { closeVixModal(); return; }
      if (!el('detailModal').hidden) { closeModal(); return; }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && state.view === 'editor') {
      e.preventDefault();
      saveEditor(false);
    }
  });

  /* ---- Artefactos y Cobertura ---- */
  function renderArtifacts() {
    var data = state.statusData;
    var meta = data && data.meta ? data.meta : null;
    var manifest = data && data.manifest ? data.manifest : null;

    var metersEl = el('coverageMeters');
    if (meta && meta.coverage && meta.counts && meta.counts.total > 0) {
      var total = meta.counts.total;
      var seriesTotal = meta.counts.series || 0;
      var rows = [
        { label: 'Con sinopsis', count: meta.coverage.withSynopsis, den: total },
        { label: 'Con rating', count: meta.coverage.withRating, den: total },
        { label: 'Con portada', count: meta.coverage.withPoster, den: total },
        { label: 'Con ID interno', count: meta.coverage.withId, den: total },
        { label: 'Series con episodios', count: meta.coverage.withEpisodes, den: seriesTotal }
      ];
      metersEl.innerHTML = rows.map(function(row) {
        var pct = row.den > 0 ? Math.min(100, Math.round((row.count / row.den) * 100)) : 0;
        return '<div class="meter-row">' +
          '<div class="meter-head"><span>' + esc(row.label) + '</span>' +
          '<span class="mono">' + fmtNum(row.count) + '/' + fmtNum(row.den) + ' (' + pct + '%)</span></div>' +
          '<div class="meter-track"><div class="meter-fill" style="width:' + pct + '%"></div></div>' +
        '</div>';
      }).join('');
    } else {
      metersEl.innerHTML = '<div class="notice">Aún no hay métricas de cobertura publicadas.</div>';
    }

    var tbody = el('manifestTableBody');
    if (manifest && Array.isArray(manifest.files) && manifest.files.length > 0) {
      tbody.innerHTML = manifest.files.map(function(file) {
        var shortName = String(file.key || '').split('/').pop();
        var href = '/api/file/' + encodeURIComponent(shortName);
        return '<tr>' +
          '<td class="mono">' + esc(shortName) + '</td>' +
          '<td class="col-num">' + esc(fmtBytes(file.bytes)) + '</td>' +
          '<td class="mono" style="font-size:12px;color:var(--ink-secondary)">' + esc(String(file.sha256 || '').slice(0, 24)) + '…</td>' +
          '<td class="col-actions">' +
            '<a class="btn btn-xs" href="' + esc(href) + '" download="' + esc(shortName) + '">Descargar</a> ' +
            '<button type="button" class="btn btn-xs" data-copy-sha="' + esc(file.sha256) + '">Copiar SHA</button>' +
          '</td>' +
        '</tr>';
      }).join('');
    } else {
      tbody.innerHTML = '<tr><td colspan="4" style="color:var(--ink-muted);text-align:center;padding:20px">Sin manifiesto publicado todavía.</td></tr>';
    }
  }

  el('manifestTableBody').addEventListener('click', function(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn) return;
    var sha = btn.getAttribute('data-copy-sha');
    if (sha) copyText(sha, btn);
  });

  /* ---- Consola API & Snippets ---- */
  function renderEndpointList(sampleEndpoints) {
    var list = PUBLIC_ENDPOINTS.concat(Array.isArray(sampleEndpoints) ? sampleEndpoints : []);
    el('endpointList').innerHTML = list.map(function(ep) {
      return '<div class="endpoint-item">' +
        '<div style="min-width:0"><span class="endpoint-path">GET ' + esc(ep.path) + '</span>' +
        '<span class="endpoint-desc">' + esc(ep.desc) + '</span></div>' +
        '<button type="button" class="btn btn-xs" data-test-ep="' + esc(ep.path) + '">Probar</button>' +
      '</div>';
    }).join('');

    var origin = window.location.origin;
    var fetchEl = el('fetchSnippet');
    if (fetchEl) {
      fetchEl.textContent =
        '// Lectura con filtros (CORS abierto *)\\n' +
        'const res = await fetch("' + origin + '/api/search?genre=Accion&sort=rating&limit=20");\\n' +
        'const { items, hasMore } = await res.json();\\n' +
        '// Crear una película o serie por API:\\n' +
        'await fetch("' + origin + '/api/titles", {\\n' +
        '  method: "POST",\\n' +
        '  headers: { "Content-Type": "application/json" },\\n' +
        '  body: JSON.stringify({ type: "movie", title: "Mi Película", year: 2026, servers: [] })\\n' +
        '});';
    }
    var localEl = el('localCliSnippet');
    if (localEl) {
      localEl.textContent =
        '# 1. Pelisplushd + ViX combinados en un solo catálogo (0 cuota Cloudflare)\\n' +
        'npm run scrape -- --source=all --mode=full --publish=cf\\n' +
        '# 2. Extraer solo ViX y combinarlo con tu catálogo actual en out/\\n' +
        'npm run scrape -- --source=vix --mode=full --merge --publish=cf\\n' +
        '# 3. Actualizar solo Pelisplushd incremental + publicar a 64 shards KV\\n' +
        'npm run scrape -- --source=pelisplushd --mode=full --incremental --publish=cf';
    }
    el('curlSnippet').textContent =
      'JOB=$(curl -s -X POST ' + origin + '/api/scrape -H "Content-Type: application/json" -d \\'{"mode":"lite","pageLimit":1}\\' | jq -r .jobId)\\n' +
      'while [ "$(curl -s -X POST ' + origin + '/api/scrape/$JOB/step | jq -r .done)" != "true" ]; do sleep 0.2; done';
  }

  function setImportStatus(text, kind) {
    var box = el('importStatusLine');
    if (!box) return;
    if (!text) { box.hidden = true; box.textContent = ''; box.className = 'notice'; return; }
    box.hidden = false;
    box.textContent = text;
    box.className = 'notice' + (kind === 'ok' ? ' notice-ok' : kind === 'error' ? ' notice-error' : '');
  }

  function handleCatalogFileImport(file) {
    if (!file) return;
    var btn = el('importFileBtn');
    if (btn) btn.disabled = true;
    setImportStatus('Leyendo ' + file.name + '…', '');

    file.text()
      .then(function(raw) {
        var parsed = JSON.parse(raw);
        var titles = [];
        if (Array.isArray(parsed.titles)) titles = parsed.titles;
        else {
          if (Array.isArray(parsed.movies)) titles = titles.concat(parsed.movies);
          if (Array.isArray(parsed.series)) titles = titles.concat(parsed.series);
        }
        if (!titles.length) throw new Error('El archivo no contiene películas ni series.');
        var mode = (parsed.meta && parsed.meta.mode) || 'fast';
        var chunkSize = 250;
        var totalChunks = Math.ceil(titles.length / chunkSize);
        var idx = 0;

        function sendNext() {
          var start = idx * chunkSize;
          var batch = titles.slice(start, start + chunkSize);
          setImportStatus('Subiendo lote ' + (idx + 1) + '/' + totalChunks + '…', '');
          return api('/api/import', {
            method: 'POST',
            body: JSON.stringify({ mode: mode, reset: idx === 0, finalize: idx === totalChunks - 1, titles: batch })
          })
            .then(parseJsonResponse)
            .then(function(res) {
              idx++;
              if (idx < totalChunks) return sendNext();
              var c = res && res.meta && res.meta.counts;
              setImportStatus('Catálogo importado: ' + titles.length + ' títulos' + (c ? ' (' + c.movies + ' películas, ' + c.series + ' series).' : '.'), 'ok');
              loadStatus();
              loadGenres();
              hydrateDynamicEndpoints();
              if (state.view === 'explorer') loadExplorer();
            });
        }
        return sendNext();
      })
      .catch(function(err) {
        setImportStatus('Error al importar catálogo: ' + (err && err.message ? err.message : String(err)), 'error');
      })
      .finally(function() {
        if (btn) btn.disabled = false;
        var inp = el('importFileInput');
        if (inp) inp.value = '';
      });
  }

  function hydrateDynamicEndpoints() {
    api('/api/search?limit=20', { method: 'GET' })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(data) {
        if (!data || !Array.isArray(data.items) || !data.items.length) return;
        var movie = null;
        var series = null;
        for (var i = 0; i < data.items.length; i++) {
          if (!movie && data.items[i].type === 'movie') movie = data.items[i];
          if (!series && data.items[i].type === 'series') series = data.items[i];
        }
        var extras = [];
        if (movie) extras.push({ path: '/api/title/movie/' + encodeURIComponent(movie.slug) + '/servers', desc: 'Servidores reales (' + movie.title + ')' });
        if (series) extras.push({ path: '/api/episode/' + encodeURIComponent(series.slug) + '/1/1', desc: 'Servidores episodio S1E1 (' + series.title + ')' });
        if (extras.length) renderEndpointList(extras);
      })
      .catch(function() {});
  }

  function runEndpointTest(path) {
    var started = performance.now();
    el('apiRespMeta').textContent = 'GET ' + path + ' · consultando…';
    el('apiRespBody').textContent = 'Cargando…';
    el('copyApiRespBtn').disabled = true;

    fetch(path, { headers: { Accept: 'application/json' } })
      .then(function(r) {
        var ms = Math.round(performance.now() - started);
        var etag = r.headers.get('ETag');
        var xcache = r.headers.get('X-Cache');
        var acao = r.headers.get('Access-Control-Allow-Origin');
        return r.text().then(function(txt) {
          var formatted = txt;
          try { formatted = JSON.stringify(JSON.parse(txt), null, 2); } catch (_) {}
          if (formatted.length > 24000) formatted = formatted.slice(0, 24000) + '\\n… (truncado en visor)';
          state.lastApiJson = formatted;
          el('apiRespMeta').textContent =
            'HTTP ' + r.status + ' · ' + ms + ' ms' +
            (acao ? ' · CORS ' + acao : '') +
            (xcache ? ' · Cache ' + xcache : '') +
            (etag ? ' · ETag ' + etag : '');
          el('apiRespBody').textContent = formatted;
          el('copyApiRespBtn').disabled = false;
        });
      })
      .catch(function(err) {
        el('apiRespMeta').textContent = 'Error de red';
        el('apiRespBody').textContent = String(err);
      });
  }

  el('endpointList').addEventListener('click', function(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn) return;
    var path = btn.getAttribute('data-test-ep');
    if (path) runEndpointTest(path);
  });

  el('copyApiRespBtn').addEventListener('click', function() { if (state.lastApiJson) copyText(state.lastApiJson, this); });
  el('copyLocalCliBtn').addEventListener('click', function() { copyText('npm run scrape -- --source=all --mode=full --publish=cf', this); });
  el('copyFetchBtn').addEventListener('click', function() { copyText(el('fetchSnippet').textContent, this); });
  el('copyCurlBtn').addEventListener('click', function() { copyText(el('curlSnippet').textContent, this); });

  if (el('importFileBtn') && el('importFileInput')) {
    el('importFileBtn').addEventListener('click', function() { el('importFileInput').click(); });
    el('importFileInput').addEventListener('change', function() {
      if (this.files && this.files[0]) handleCatalogFileImport(this.files[0]);
    });
  }

  el('refreshAllBtn').addEventListener('click', function() {
    loadStatus();
    loadJobsHistory();
    loadGenres();
    hydrateDynamicEndpoints();
    if (state.view === 'explorer') loadExplorer();
    showToast('Datos actualizados', '');
  });

  /* ---- Arranque inicial ---- */
  renderEndpointList([]);
  loadStatus();
  loadJobsHistory();
  loadGenres();
  hydrateDynamicEndpoints();
})();
`;
