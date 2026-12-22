/** Lógica cliente del panel de administración (sin dependencias externas, XSS-safe). */

export const ADMIN_SCRIPT = `
(function() {
  var VIEW_TITLES = {
    overview: 'Resumen y Scrape',
    explorer: 'Explorador de catálogo',
    artifacts: 'Artefactos y cobertura',
    api: 'API y Referencia'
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
    { path: '/api/search?q=&limit=10', desc: 'Búsqueda paginada por título o slug' },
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

  var state = {
    view: 'overview',
    mode: 'fast',
    jobId: null,
    activeJob: null,
    jobs: [],
    statusData: null,
    explorer: {
      q: '',
      type: '',
      year: '',
      sort: '',
      offset: 0,
      limit: 20,
      total: 0,
      items: []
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

  function showMsg(text, kind) {
    var box = el('msg');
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

  function copyText(text, btn) {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(function() {
      if (!btn) return;
      var orig = btn.textContent;
      btn.textContent = 'Copiado';
      setTimeout(function() { btn.textContent = orig; }, 1400);
    }).catch(function() {});
  }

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

    if (viewName === 'explorer') loadExplorer();
    if (viewName === 'artifacts') renderArtifacts();
  }

  var navBtns = document.querySelectorAll('.nav-btn[data-view]');
  for (var i = 0; i < navBtns.length; i++) {
    navBtns[i].addEventListener('click', function() {
      setView(this.getAttribute('data-view'));
    });
  }

  el('menuToggle').addEventListener('click', function() {
    var sidebar = el('sidebar');
    var open = sidebar.classList.toggle('is-open');
    this.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  /* ---- Estado global /status ---- */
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
        '<span class="tabular">' + fmtNum(meta.errors || 0) + ' errores</span>';
    } else {
      el('kpiMovies').textContent = '0';
      el('kpiSeries').textContent = '0';
      el('kpiEpisodes').textContent = '0';
      el('kpiServers').textContent = '0';
      el('kpiSeasonsNote').textContent = '0 temporadas';
      el('navTotalCount').textContent = '0';
      el('catalogMetaLine').textContent = 'Sin catálogo publicado todavía';
    }

    el('navFileCount').textContent = manifest && Array.isArray(manifest.files) ? String(manifest.files.length) : '0';
    var statusLabel = STATUS_LABELS[st.status] || st.status || 'Inactivo';
    el('kpiStateNote').textContent = 'Estado: ' + statusLabel;
  }

  /* ---- Selector de modo ---- */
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
        return {
          rateText: pRate.toFixed(1) + ' págs/s',
          etaText: pEta > 1 ? ('ETA ~' + fmtSeconds(pEta)) : ''
        };
      }
    }
    if (job.phase === 'enrichTitles' && job.processed) {
      var proc = job.processed.titles || 0;
      var total = (job.discovered ? (job.discovered.movies + job.discovered.series) : 0);
      if (proc > 0) {
        var tRate = proc / elapsedSec;
        var tEta = total > proc ? ((total - proc) / tRate) : 0;
        return {
          rateText: tRate.toFixed(1) + ' títulos/s',
          etaText: tEta > 1 ? ('ETA ~' + fmtSeconds(tEta)) : ''
        };
      }
    }
    if (job.phase === 'enrichEpisodes' && job.processed) {
      var eps = job.processed.episodes || 0;
      var totEps = job.processed.totalEpisodes || 0;
      if (eps > 0) {
        var eRate = eps / elapsedSec;
        var eEta = totEps > eps ? ((totEps - eps) / eRate) : 0;
        return {
          rateText: eRate.toFixed(1) + ' eps/s',
          etaText: eEta > 1 ? ('ETA ~' + fmtSeconds(eEta)) : ''
        };
      }
    }
    if (job.phase === 'done' && job.processed && job.processed.titles > 0) {
      return {
        rateText: (job.processed.titles / elapsedSec).toFixed(1) + ' títulos/s',
        etaText: ''
      };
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
          if (i < currentIdx) {
            stepState = 'done';
            label = 'Completado';
          } else if (i === currentIdx) {
            stepState = 'active';
            label = 'En curso';
          }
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
    if (job.phase === 'discover' && job.pages && (job.pages.maxMovie + job.pages.maxSeries) <= 0) {
      return 1;
    }
    return Math.max(1, maxAllowed);
  }

  function isTransientError(err) {
    var st = err && err.status;
    if (!st) return true; // error de red o timeout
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
      while (state.driver.inFlight < cap) {
        launchOne();
      }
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
          if (j && j.metrics && j.metrics.skipped) {
            state.driver.skippedTotal += j.metrics.skipped;
          }

          // Recuperación gradual de carriles tras pasos limpios.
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

          var delay = (j && j.busy) ? 240 : 0;
          setTimeout(maybeLaunchLanes, delay);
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
            showMsg(
              'Auto-regulando a ' + state.driver.activeLanes + ' carril(es) tras ' + err.message +
              ' · reintento automático ' + consecutiveErrors + '/15 en ' + (waitMs / 1000).toFixed(1) + ' s…',
              'warn'
            );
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
        if (autoDrive && j.job.status === 'running' && !state.drivingJobId) {
          driveJob(j.job.jobId);
        }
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
          if (state.jobs[0].status === 'running' && !state.drivingJobId) {
            driveJob(state.jobs[0].jobId);
          }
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
          '<button type="button" class="btn btn-sm" data-select-job="' + esc(job.jobId) + '">Ver</button>' +
          (canResume ? ' <button type="button" class="btn btn-sm" data-resume-job="' + esc(job.jobId) + '">Reanudar</button>' : '') +
        '</td>' +
      '</tr>';
    }).join('');
  }

  el('jobsTableBody').addEventListener('click', function(e) {
    var target = e.target;
    if (!target || target.tagName !== 'BUTTON') return;
    var selectId = target.getAttribute('data-select-job');
    var resumeId = target.getAttribute('data-resume-job');
    if (selectId) {
      state.jobId = selectId;
      pollCurrentJob(false);
    } else if (resumeId) {
      resumeJobById(resumeId);
    }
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
      .catch(function(err) {
        showMsg('Error: ' + err.message, 'error');
      })
      .finally(function() {
        el('start').disabled = false;
      });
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
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function(j) {
        showMsg('Job cancelado: ' + j.jobId, 'warn');
        pollCurrentJob(false);
        loadJobsHistory();
        loadStatus();
      })
      .catch(function(err) {
        showMsg('Error al cancelar: ' + err.message, 'error');
      });
  });

  function resumeJobById(jobId) {
    api('/api/scrape/' + encodeURIComponent(jobId) + '/resume', { method: 'POST' })
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function(j) {
        state.jobId = j.jobId;
        if (j.job) renderJobPanel(j.job);
        showMsg('Job reanudado: continuando extracción…', 'ok');
        loadJobsHistory();
        loadStatus();
        driveJob(j.jobId);
      })
      .catch(function(err) {
        showMsg('Error al reanudar: ' + err.message, 'error');
      });
  }

  el('resumeBtn').addEventListener('click', function() {
    if (state.jobId) resumeJobById(state.jobId);
  });

  el('refreshJobsBtn').addEventListener('click', loadJobsHistory);

  /* ---- Explorador de catálogo ---- */
  function loadExplorer() {
    var ex = state.explorer;
    var params = new URLSearchParams();
    if (ex.q) params.set('q', ex.q);
    if (ex.type) params.set('type', ex.type);
    if (ex.year && /^\\d{4}$/.test(ex.year)) params.set('year', ex.year);
    if (ex.sort) params.set('sort', ex.sort);
    params.set('limit', String(ex.limit));
    params.set('offset', String(ex.offset));

    api('/api/search?' + params.toString(), { method: 'GET' })
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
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
    el('explorerCountLine').textContent = fmtNum(ex.total) + ' resultados';

    if (errorMessage || ex.items.length === 0) {
      el('explorerTableWrap').hidden = true;
      el('explorerPagination').hidden = true;
      el('explorerEmpty').hidden = false;
      el('explorerEmptyTitle').textContent = errorMessage ? 'Índice no disponible' : 'Sin resultados';
      el('explorerEmptyDesc').textContent = errorMessage || 'Prueba con otro término o limpia los filtros activos.';
      return;
    }

    el('explorerEmpty').hidden = true;
    el('explorerTableWrap').hidden = false;
    el('explorerPagination').hidden = false;

    el('explorerTableBody').innerHTML = ex.items.map(function(item) {
      var typeLabel = item.type === 'series' ? 'Serie' : 'Película';
      var initial = (item.title || '?').slice(0, 2).toUpperCase();
      var posterHtml = item.poster
        ? '<img class="poster-thumb" src="' + esc(item.poster) + '" alt="Portada de ' + esc(item.title) + '" referrerpolicy="no-referrer" loading="lazy" onerror="this.style.display=\\'none\\';this.nextElementSibling.style.display=\\'flex\\'">' +
          '<div class="poster-fallback" style="display:none" aria-hidden="true">' + esc(initial) + '</div>'
        : '<div class="poster-fallback" aria-hidden="true">' + esc(initial) + '</div>';

      var ratingText = item.rating != null ? Number(item.rating).toFixed(1) + ' / 10' : '—';
      return '<tr>' +
        '<td><div class="title-cell">' + posterHtml +
          '<div style="min-width:0"><span class="title-name">' + esc(item.title) + '</span>' +
          '<span class="title-slug">' + esc(item.slug) + '</span></div></div></td>' +
        '<td>' + esc(typeLabel) + '</td>' +
        '<td class="col-num">' + (item.year ? esc(item.year) : '—') + '</td>' +
        '<td class="col-num">' + esc(ratingText) + '</td>' +
        '<td class="col-actions"><button type="button" class="btn btn-sm" data-open-type="' + esc(item.type) + '" data-open-slug="' + esc(item.slug) + '">Ver ficha</button></td>' +
      '</tr>';
    }).join('');

    var start = ex.offset + 1;
    var end = Math.min(ex.offset + ex.items.length, ex.total);
    el('pageInfo').textContent = 'Mostrando ' + fmtNum(start) + '–' + fmtNum(end) + ' de ' + fmtNum(ex.total);
    el('prevPageBtn').disabled = ex.offset <= 0;
    el('nextPageBtn').disabled = ex.offset + ex.limit >= ex.total;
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
      var val = this.getAttribute('data-type-filter');
      state.explorer.type = val;
      state.explorer.offset = 0;
      for (var k = 0; k < typeBtns.length; k++) {
        typeBtns[k].setAttribute('aria-pressed', typeBtns[k] === this ? 'true' : 'false');
      }
      loadExplorer();
    });
  }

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

  el('clearFiltersBtn').addEventListener('click', function() {
    state.explorer.q = '';
    state.explorer.type = '';
    state.explorer.year = '';
    state.explorer.sort = '';
    state.explorer.offset = 0;
    el('searchInput').value = '';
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

  /* ---- Inspector de ficha (Modal) ---- */
  el('explorerTableBody').addEventListener('click', function(e) {
    var btn = e.target;
    if (!btn || btn.tagName !== 'BUTTON') return;
    var type = btn.getAttribute('data-open-type');
    var slug = btn.getAttribute('data-open-slug');
    if (type && slug) openTitleDetail(type, slug);
  });

  function openTitleDetail(type, slug) {
    el('detailModal').hidden = false;
    el('modalTitle').textContent = 'Cargando ficha…';
    el('modalMeta').textContent = '';
    el('modalBody').innerHTML = '<div class="notice">Consultando /api/title/' + esc(type) + '/' + esc(slug) + '…</div>';
    state.detail.tab = 'structured';
    state.detail.langFilter = '';
    state.detail.kindFilter = '';
    state.detail.openEpisodes = {};
    state.detail.loadingEpisodes = {};
    el('tabStructuredBtn').setAttribute('aria-pressed', 'true');
    el('tabJsonBtn').setAttribute('aria-pressed', 'false');

    api('/api/title/' + encodeURIComponent(type) + '/' + encodeURIComponent(slug), { method: 'GET' })
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function(title) {
        state.detail.data = title;
        renderTitleDetail();
      })
      .catch(function(err) {
        el('modalTitle').textContent = 'Error al cargar ficha';
        el('modalBody').innerHTML = '<div class="notice notice-error">' + esc(err.message) + '</div>';
      });
  }

  function isWrapperUrl(u) {
    return typeof u === 'string' && /(?:^|\\.)(?:embed69|xupalace)\\.[a-z]{2,}/i.test(u);
  }

  function renderServersTable(servers, langFilter, kindFilter) {
    var list = (Array.isArray(servers) ? servers : []).filter(function(s) {
      if (langFilter && String(s.language || '').toUpperCase() !== langFilter) return false;
      if (kindFilter && (s.kind || 'stream') !== kindFilter) return false;
      return true;
    });
    if (!list.length) {
      return '<div class="notice">No hay servidores reales para este filtro.</div>';
    }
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
          '<td class="col-actions"><button type="button" class="btn btn-sm" data-copy-url="' + esc(s.url) + '">Copiar</button></td>' +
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
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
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
      .catch(function(err) {
        state.detail.loadingEpisodes[key] = 'error:' + err.message;
      })
      .finally(function() {
        if (state.detail.loadingEpisodes[key] === true) {
          delete state.detail.loadingEpisodes[key];
        }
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
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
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
      t.rating && t.rating.value != null ? ('IMDb ' + t.rating.value + '/10') : 'Sin rating',
      'ID ' + t.id
    ];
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

    var genres = (t.genres || []).map(function(g) { return g.name; }).join(' · ') || '—';
    var directors = (t.directors || []).map(function(d) { return d.name; }).join(', ') || '—';
    var cast = (t.cast || []).slice(0, 8).map(function(c) { return c.name; }).join(', ') || '—';
    var countries = (t.countries || []).map(function(c) { return c.name; }).join(', ') || '—';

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
            langControls +
            kindControls +
            '<button type="button" class="btn btn-sm" id="resolveMovieServersBtn" data-resolve-movie="' + (hasUnresolved ? '0' : '1') + '">' + (hasUnresolved ? 'Resolver servidores' : 'Actualizar') + '</button>' +
          '</div>' +
        '</div>' +
        renderServersTable(movieServers, state.detail.langFilter, state.detail.kindFilter) +
      '</div>';
    }

    var seasonsHtml = '';
    if (Array.isArray(t.seasons) && t.seasons.length > 0) {
      seasonsHtml = '<div><h3 class="panel-title" style="margin-bottom:8px">Temporadas y servidores por episodio (' + t.seasons.length + ' · ' + fmtNum(t.episodesCount) + ' episodios)</h3>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        t.seasons.map(function(s, idx) {
          return '<details class="season-block"' + (idx === 0 ? ' open' : '') + '>' +
            '<summary>Temporada ' + esc(s.number) + ' · ' + s.episodes.length + ' episodios</summary>' +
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
                    '<button type="button" class="btn btn-sm" data-ep-season="' + esc(ep.season) + '" data-ep-num="' + esc(ep.number) + '" data-ep-needs="' + (needsResolve ? '1' : '0') + '"' + (loadState === true ? ' disabled' : '') + '>' + esc(btnLabel) + '</button>' +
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
            '<a href="' + esc(t.url) + '" target="_blank" rel="noopener">Abrir ficha origen</a>' +
            '<span aria-hidden="true">·</span>' +
            '<a href="/api/title/' + encodeURIComponent(t.type) + '/' + encodeURIComponent(t.slug) + '/servers" target="_blank" rel="noopener">JSON servidores</a>' +
            (t.views != null ? '<span aria-hidden="true">·</span><span class="tabular">' + fmtNum(t.views) + ' vistas</span>' : '') +
            '<span aria-hidden="true">·</span><span class="mono">checksum ' + esc(t.checksum) + '</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="kv-grid">' +
        '<div><span class="kv-label">Géneros</span><span class="kv-val">' + esc(genres) + '</span></div>' +
        '<div><span class="kv-label">Dirección</span><span class="kv-val">' + esc(directors) + '</span></div>' +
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
    if (copyUrl) {
      copyText(copyUrl, btn);
      return;
    }

    if (btn.hasAttribute('data-srv-lang')) {
      state.detail.langFilter = btn.getAttribute('data-srv-lang') || '';
      renderTitleDetail();
      return;
    }

    if (btn.hasAttribute('data-srv-kind')) {
      state.detail.kindFilter = btn.getAttribute('data-srv-kind') || '';
      renderTitleDetail();
      return;
    }

    if (btn.hasAttribute('data-resolve-movie')) {
      refreshMovieServers(btn.getAttribute('data-resolve-movie') === '1');
      return;
    }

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

  function closeModal() {
    el('detailModal').hidden = true;
  }

  el('closeModalBtn').addEventListener('click', closeModal);
  el('detailModal').addEventListener('click', function(e) {
    if (e.target === this) closeModal();
  });
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && !el('detailModal').hidden) closeModal();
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
        { label: 'Con rating IMDb', count: meta.coverage.withRating, den: total },
        { label: 'Con portada', count: meta.coverage.withPoster, den: total },
        { label: 'Con ID interno', count: meta.coverage.withId, den: total },
        { label: 'Series con episodios', count: meta.coverage.withEpisodes, den: seriesTotal }
      ];
      metersEl.innerHTML = rows.map(function(row) {
        var pct = row.den > 0 ? Math.round((row.count / row.den) * 100) : 0;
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
            '<a class="btn btn-sm" href="' + esc(href) + '" download="' + esc(shortName) + '">Descargar</a> ' +
            '<button type="button" class="btn btn-sm" data-copy-sha="' + esc(file.sha256) + '">Copiar SHA</button>' +
          '</td>' +
        '</tr>';
      }).join('');
    } else {
      tbody.innerHTML = '<tr><td colspan="4" style="color:var(--ink-muted);text-align:center;padding:20px">Sin manifiesto publicado todavía.</td></tr>';
    }
  }

  el('manifestTableBody').addEventListener('click', function(e) {
    var btn = e.target;
    if (!btn || btn.tagName !== 'BUTTON') return;
    var sha = btn.getAttribute('data-copy-sha');
    if (sha) copyText(sha, btn);
  });

  /* ---- Consola API ---- */
  function renderEndpointList(sampleEndpoints) {
    var list = PUBLIC_ENDPOINTS.concat(Array.isArray(sampleEndpoints) ? sampleEndpoints : []);
    el('endpointList').innerHTML = list.map(function(ep) {
      return '<div class="endpoint-item">' +
        '<div style="min-width:0"><span class="endpoint-path">GET ' + esc(ep.path) + '</span>' +
        '<span class="endpoint-desc">' + esc(ep.desc) + '</span></div>' +
        '<button type="button" class="btn btn-sm" data-test-ep="' + esc(ep.path) + '">Probar</button>' +
      '</div>';
    }).join('');

    var origin = window.location.origin;
    var fetchEl = el('fetchSnippet');
    if (fetchEl) {
      fetchEl.textContent =
        '// Desde cualquier dominio, app web o móvil (CORS abierto *)\\n' +
        'const res = await fetch("' + origin + '/api/search?limit=20");\\n' +
        'const { items, hasMore } = await res.json();\\n' +
        '// Servidores reales de una película o episodio:\\n' +
        'const srv = await fetch("' + origin + '/api/title/movie/" + items[0].slug + "/servers").then(r => r.json());';
    }
    var localEl = el('localCliSnippet');
    if (localEl) {
      localEl.textContent =
        '# 1. Catálogo completo ultra rápido + publicar directo a Cloudflare KV (0 requests al Worker)\\n' +
        'npm run scrape -- --mode=fast --publish=cf\\n' +
        '# 2. Incluir servidores reales descifrados de todas las películas\\n' +
        'npm run scrape -- --mode=lite --publish=cf\\n' +
        '# 3. Actualizar solo títulos nuevos en segundos (incremental)\\n' +
        'npm run scrape -- --mode=fast --incremental --publish=cf\\n' +
        '# 4. O publicar un out/ ya generado hacia este servidor por HTTP\\n' +
        'node scripts/publish-cf.mjs --dir=out --url=' + origin;
    }
    el('curlSnippet').textContent =
      'JOB=$(curl -s -X POST ' + origin + '/api/scrape -H "Content-Type: application/json" -d \\'{"mode":"lite","pageLimit":1}\\' | jq -r .jobId)\\n' +
      'while [ "$(curl -s -X POST ' + origin + '/api/scrape/$JOB/step | jq -r .done)" != "true" ]; do sleep 0.2; done';
  }

  function setImportStatus(text, kind) {
    var box = el('importStatusLine');
    if (!box) return;
    if (!text) {
      box.hidden = true;
      box.textContent = '';
      box.className = 'notice';
      return;
    }
    box.hidden = false;
    box.textContent = text;
    box.className = 'notice' + (kind ? ' ' + kind : '');
  }

  function handleCatalogFileImport(file) {
    if (!file) return;
    var btn = el('importFileBtn');
    if (btn) btn.disabled = true;
    setImportStatus('Leyendo ' + file.name + '…', '');

    file.text()
      .then(function(raw) {
        var parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          throw new Error('JSON inválido: ' + err.message);
        }

        var titles = [];
        if (Array.isArray(parsed.titles)) {
          titles = parsed.titles;
        } else {
          if (Array.isArray(parsed.movies)) titles = titles.concat(parsed.movies);
          if (Array.isArray(parsed.series)) titles = titles.concat(parsed.series);
        }
        if (!titles.length) {
          throw new Error('El archivo no contiene películas ni series (movies/series/titles).');
        }

        var mode = (parsed.meta && parsed.meta.mode) || 'fast';
        var chunkSize = 250;
        var totalChunks = Math.ceil(titles.length / chunkSize);
        var idx = 0;

        function sendNext() {
          var start = idx * chunkSize;
          var batch = titles.slice(start, start + chunkSize);
          var isFirst = idx === 0;
          var isLast = idx === totalChunks - 1;
          setImportStatus(
            'Subiendo lote ' + (idx + 1) + '/' + totalChunks + ' (' + Math.min(start + batch.length, titles.length) + '/' + titles.length + ' títulos)…',
            ''
          );

          return api('/api/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: mode,
              reset: isFirst,
              finalize: isLast,
              titles: batch
            })
          })
            .then(parseJsonResponse)
            .then(function(res) {
              idx++;
              if (idx < totalChunks) return sendNext();
              var c = res && res.meta && res.meta.counts;
              setImportStatus(
                'Catálogo importado correctamente: ' + titles.length + ' títulos publicados' +
                (c ? ' (' + c.movies + ' películas, ' + c.series + ' series, ' + c.servers + ' servidores).' : '.'),
                'ok'
              );
              loadStatus();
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
        if (movie) {
          extras.push({
            path: '/api/title/movie/' + encodeURIComponent(movie.slug) + '/servers',
            desc: 'Servidores reales descifrados de película (' + movie.title + ')'
          });
        }
        if (series) {
          extras.push({
            path: '/api/episode/' + encodeURIComponent(series.slug) + '/1/1',
            desc: 'Servidores reales de episodio S1E1 (' + series.title + ')'
          });
        }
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
          if (formatted.length > 24000) {
            formatted = formatted.slice(0, 24000) + '\\n… (truncado en visor; descarga el archivo para ver completo)';
          }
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
    var btn = e.target;
    if (!btn || btn.tagName !== 'BUTTON') return;
    var path = btn.getAttribute('data-test-ep');
    if (path) runEndpointTest(path);
  });

  el('copyApiRespBtn').addEventListener('click', function() {
    if (state.lastApiJson) copyText(state.lastApiJson, this);
  });

  if (el('copyLocalCliBtn')) {
    el('copyLocalCliBtn').addEventListener('click', function() {
      copyText('npm run scrape -- --mode=fast --publish=cf', this);
    });
  }

  if (el('importFileBtn') && el('importFileInput')) {
    el('importFileBtn').addEventListener('click', function() {
      el('importFileInput').click();
    });
    el('importFileInput').addEventListener('change', function() {
      if (this.files && this.files[0]) {
        handleCatalogFileImport(this.files[0]);
      }
    });
  }

  if (el('copyFetchBtn')) {
    el('copyFetchBtn').addEventListener('click', function() {
      copyText(el('fetchSnippet').textContent, this);
    });
  }

  el('copyCurlBtn').addEventListener('click', function() {
    copyText(el('curlSnippet').textContent, this);
  });

  el('refreshAllBtn').addEventListener('click', function() {
    loadStatus();
    loadJobsHistory();
    hydrateDynamicEndpoints();
    if (state.jobId) pollCurrentJob();
    if (state.view === 'explorer') loadExplorer();
  });

  /* ---- Inicialización ---- */
  renderEndpointList();
  loadStatus();
  loadJobsHistory();
  hydrateDynamicEndpoints();
})();
`;
