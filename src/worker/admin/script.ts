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
    { path: '/health', desc: 'Información del servicio y endpoints' },
    { path: '/api/status', desc: 'Estado del worker, último run y meta' },
    { path: '/api/meta', desc: 'Conteos y cobertura del catálogo' },
    { path: '/api/search?q=&limit=10', desc: 'Búsqueda paginada sobre el índice' },
    { path: '/api/index', desc: 'Índice ligero completo' },
    { path: '/api/catalog/movies', desc: 'Todas las películas normalizadas' },
    { path: '/api/catalog/series', desc: 'Todas las series normalizadas' },
    { path: '/api/file/manifest.json', desc: 'Manifiesto con tamaños y SHA-256' }
  ];

  var state = {
    view: 'overview',
    token: null,
    authenticated: false,
    mode: 'full',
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
      tab: 'structured'
    },
    lastApiJson: ''
  };

  var pollTimer = null;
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
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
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
        if (data && data.state && data.state.activeJobId && state.authenticated && !state.jobId) {
          state.jobId = data.state.activeJobId;
          pollCurrentJob();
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

    el('adminConfigWarning').hidden = !(data && data.adminConfigured === false);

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

  /* ---- Autenticación ---- */
  function setAuthenticated(ok) {
    state.authenticated = ok;
    el('panel').hidden = !ok;
    el('disconnectBtn').hidden = !ok;
    el('connect').textContent = ok ? 'Conectado' : 'Conectar';
    el('topbarAuthText').textContent = ok ? 'Admin autenticado' : 'Sesión sin autenticar';
    if (ok) {
      try { sessionStorage.setItem('pivote_admin_token', state.token || ''); } catch (_) {}
      loadJobsHistory();
    } else {
      try { sessionStorage.removeItem('pivote_admin_token'); } catch (_) {}
      stopPolling();
    }
  }

  function verifyAndConnect(tokenValue, silent) {
    var trimmed = (tokenValue || '').trim();
    if (!trimmed) {
      if (!silent) showMsg('Token requerido. Ingresa tu ADMIN_TOKEN para conectar.', 'error');
      return;
    }
    state.token = trimmed;
    if (!silent) showMsg('Verificando token…', '');
    api('/api/admin/verify', { method: 'GET' })
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function() {
        setAuthenticated(true);
        if (!silent) showMsg('Sesión administrativa verificada correctamente.', 'ok');
      })
      .catch(function(err) {
        state.token = null;
        setAuthenticated(false);
        if (!silent) showMsg('Error: ' + err.message, 'error');
      });
  }

  el('authForm').addEventListener('submit', function(e) {
    e.preventDefault();
    verifyAndConnect(el('token').value, false);
  });

  el('toggleTokenBtn').addEventListener('click', function() {
    var input = el('token');
    var show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    this.textContent = show ? 'Ocultar' : 'Mostrar';
  });

  el('disconnectBtn').addEventListener('click', function() {
    state.token = null;
    state.jobId = null;
    state.activeJob = null;
    el('token').value = '';
    setAuthenticated(false);
    showMsg('Sesión cerrada.', '');
  });

  /* ---- Selector de modo ---- */
  function setMode(mode) {
    state.mode = mode === 'lite' ? 'lite' : 'full';
    el('mode').value = state.mode;
    el('modeFullBtn').setAttribute('aria-pressed', state.mode === 'full' ? 'true' : 'false');
    el('modeLiteBtn').setAttribute('aria-pressed', state.mode === 'lite' ? 'true' : 'false');
  }

  el('modeFullBtn').addEventListener('click', function() { setMode('full'); });
  el('modeLiteBtn').addEventListener('click', function() { setMode('lite'); });

  /* ---- Control de jobs ---- */
  function startPolling() {
    stopPolling();
    pollTimer = setInterval(function() {
      if (state.authenticated && state.jobId) {
        pollCurrentJob();
      }
    }, 2000);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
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
        if (job.mode === 'lite' && phase === 'enrichEpisodes') {
          stepState = 'pending';
          label = 'Omitido (lite)';
        } else if (job.phase === 'done') {
          stepState = 'done';
          label = 'Completado';
        } else if (job.phase === 'error') {
          stepState = i === 0 ? 'error' : 'pending';
          label = i === 0 ? 'Detenido' : 'Pendiente';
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
      el('jobSummaryLine').textContent = 'Sin job activo seleccionado.';
      el('job').textContent = 'Sin job.';
      el('cancelBtn').hidden = true;
      el('resumeBtn').hidden = true;
      return;
    }

    var phaseText = PHASE_LABELS[job.phase] || job.phase;
    var statusText = STATUS_LABELS[job.status] || job.status;
    el('jobSummaryLine').textContent = job.jobId + ' · ' + statusText + ' (' + phaseText + ')';

    var lines = [
      'jobId:        ' + job.jobId,
      'estado:       ' + statusText + ' (' + job.status + ')',
      'modo:         ' + job.mode + (job.pageLimit ? ' · límite ' + job.pageLimit + ' pág/sección' : ' · catálogo completo'),
      'fase:         ' + phaseText + ' (' + job.phase + ')',
      'iniciado:     ' + fmtDate(job.startedAt),
      'actualizado:  ' + fmtDate(job.updatedAt),
      'descubiertos: ' + fmtNum(job.discovered.movies) + ' películas, ' + fmtNum(job.discovered.series) + ' series',
      'procesados:   ' + fmtNum(job.processed.titles) + ' títulos, ' + fmtNum(job.processed.episodes) + ' episodios',
      'errores:      ' + fmtNum(job.errors)
    ];
    if (job.pages && (job.pages.maxMovie || job.pages.maxSeries)) {
      lines.splice(6, 0, 'páginas:      películas ' + job.pages.movie + '/' + job.pages.maxMovie + ' · series ' + job.pages.series + '/' + job.pages.maxSeries);
    }
    if (job.meta && job.meta.counts) {
      lines.push('publicado:    ' + fmtNum(job.meta.counts.total) + ' títulos · ' + fmtNum(job.meta.counts.servers) + ' servidores');
    }
    el('job').textContent = lines.join('\\n');

    el('cancelBtn').hidden = job.status !== 'running';
    el('resumeBtn').hidden = !(job.phase === 'cancelled' || job.phase === 'error');
  }

  function pollCurrentJob() {
    if (!state.jobId || !state.authenticated) return;
    api('/api/scrape/' + encodeURIComponent(state.jobId), { method: 'GET' })
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function(j) {
        if (!j || !j.job) return;
        renderJobPanel(j.job);
        if (j.job.status !== 'running') {
          stopPolling();
          loadStatus();
          loadJobsHistory();
        }
      })
      .catch(function() {});
  }

  function loadJobsHistory() {
    if (!state.authenticated) return;
    api('/api/scrape', { method: 'GET' })
      .then(function(r) { return r.json(); })
      .then(function(j) {
        state.jobs = (j && Array.isArray(j.jobs)) ? j.jobs : [];
        renderJobsTable();
        if (!state.jobId && state.jobs.length > 0) {
          state.jobId = state.jobs[0].jobId;
          renderJobPanel(state.jobs[0]);
          if (state.jobs[0].status === 'running') startPolling();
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
      return '<tr>' +
        '<td class="mono">' + esc(job.jobId) + '</td>' +
        '<td>' + esc(job.mode) + (job.pageLimit ? ' (' + esc(job.pageLimit) + 'p)' : '') + '</td>' +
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
      pollCurrentJob();
    } else if (resumeId) {
      resumeJobById(resumeId);
    }
  });

  el('start').addEventListener('click', function() {
    showMsg('', '');
    var mode = el('mode').value || state.mode;
    var pageLimit = Number(el('pageLimit').value || 0);
    var payload = { mode: mode };
    if (pageLimit > 0) payload.pageLimit = pageLimit;

    el('start').disabled = true;
    api('/api/scrape', { method: 'POST', body: JSON.stringify(payload) })
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function(j) {
        state.jobId = j.jobId;
        showMsg('Scrape iniciado: ' + j.jobId, 'ok');
        pollCurrentJob();
        loadJobsHistory();
        loadStatus();
        startPolling();
      })
      .catch(function(err) {
        showMsg('Error: ' + err.message, 'error');
      })
      .finally(function() {
        el('start').disabled = false;
      });
  });

  el('cancelBtn').addEventListener('click', function() {
    if (!state.jobId) return;
    api('/api/scrape/' + encodeURIComponent(state.jobId) + '/cancel', { method: 'POST' })
      .then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function(j) {
        stopPolling();
        showMsg('Job cancelado: ' + j.jobId, 'warn');
        pollCurrentJob();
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
        showMsg('Job reanudado: ' + j.jobId, 'ok');
        pollCurrentJob();
        loadJobsHistory();
        loadStatus();
        startPolling();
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
    if (Array.isArray(t.servers) && t.servers.length > 0) {
      serversHtml = '<div><h3 class="panel-title" style="margin-bottom:8px">Servidores (' + t.servers.length + ')</h3>' +
        '<div class="table-wrap"><table><thead><tr><th>Servidor</th><th>URL</th></tr></thead><tbody>' +
        t.servers.map(function(s) {
          return '<tr><td>' + esc(s.name) + '</td><td class="mono" style="font-size:12px;word-break:break-all"><a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.url) + '</a></td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
    }

    var seasonsHtml = '';
    if (Array.isArray(t.seasons) && t.seasons.length > 0) {
      seasonsHtml = '<div><h3 class="panel-title" style="margin-bottom:8px">Temporadas (' + t.seasons.length + ' · ' + fmtNum(t.episodesCount) + ' episodios)</h3>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        t.seasons.map(function(s, idx) {
          return '<details class="season-block"' + (idx === 0 ? ' open' : '') + '>' +
            '<summary>Temporada ' + esc(s.number) + ' · ' + s.episodes.length + ' episodios</summary>' +
            '<div class="ep-list">' +
            s.episodes.map(function(ep) {
              var srvCount = Array.isArray(ep.servers) ? ep.servers.length : 0;
              return '<div class="ep-row"><span><span class="mono">E' + String(ep.number).padStart(2, '0') + '</span> ' + esc(ep.title || ('Episodio ' + ep.number)) + '</span>' +
                '<span class="mono" style="color:var(--ink-muted)">' + (srvCount ? (srvCount + ' srv') : 'sin srv') + (ep.duration ? (' · ' + ep.duration + 'm') : '') + '</span></div>';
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
  function renderEndpointList() {
    el('endpointList').innerHTML = PUBLIC_ENDPOINTS.map(function(ep) {
      return '<div class="endpoint-item">' +
        '<div style="min-width:0"><span class="endpoint-path">GET ' + esc(ep.path) + '</span>' +
        '<span class="endpoint-desc">' + esc(ep.desc) + '</span></div>' +
        '<button type="button" class="btn btn-sm" data-test-ep="' + esc(ep.path) + '">Probar</button>' +
      '</div>';
    }).join('');

    var origin = window.location.origin;
    el('curlSnippet').textContent =
      'curl -X POST ' + origin + '/api/scrape \\\\\\n' +
      '  -H "Authorization: Bearer $ADMIN_TOKEN" \\\\\\n' +
      '  -H "Content-Type: application/json" \\\\\\n' +
      '  -d \\'{"mode":"full","pageLimit":2}\\'';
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
        return r.text().then(function(txt) {
          var formatted = txt;
          try { formatted = JSON.stringify(JSON.parse(txt), null, 2); } catch (_) {}
          if (formatted.length > 24000) {
            formatted = formatted.slice(0, 24000) + '\\n… (truncado en visor; descarga el archivo para ver completo)';
          }
          state.lastApiJson = formatted;
          el('apiRespMeta').textContent = 'HTTP ' + r.status + ' · ' + ms + ' ms' + (etag ? ' · ETag ' + etag : '');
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

  el('copyCurlBtn').addEventListener('click', function() {
    copyText(el('curlSnippet').textContent, this);
  });

  el('refreshAllBtn').addEventListener('click', function() {
    loadStatus();
    if (state.authenticated) {
      loadJobsHistory();
      if (state.jobId) pollCurrentJob();
    }
    if (state.view === 'explorer') loadExplorer();
  });

  /* ---- Inicialización ---- */
  renderEndpointList();
  loadStatus();

  try {
    var saved = sessionStorage.getItem('pivote_admin_token');
    if (saved) {
      el('token').value = saved;
      verifyAndConnect(saved, true);
    }
  } catch (_) {}
})();
`;
