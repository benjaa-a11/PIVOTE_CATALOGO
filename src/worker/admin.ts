/**
 * Panel admin mínimo, autocontenido (sin CDN ni dependencias).
 * Se sirve en GET /admin. El token ADMIN se ingresa por el usuario;
 * el panel solo permite lanzar el scrape manual y ver/cancelar el job.
 */

export const ADMIN_HTML = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pivote · Admin del catálogo</title>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#111;background:#f6f7f9}
  h1{font-size:1.4rem} h2{font-size:1.1rem;margin-top:2rem}
  input,select,button{font:inherit;padding:0.45rem 0.6rem;border:1px solid #ccc;border-radius:6px}
  button{background:#0b5fff;color:#fff;border:0;cursor:pointer}
  button:disabled{opacity:0.5;cursor:default}
  input[type=password]{width:260px}
  code{background:#eee;padding:0.1rem 0.3rem;border-radius:4px;font-size:0.9em}
  .row{display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;margin-top:0.75rem}
  pre{background:#111;color:#9f9f9f;padding:0.75rem;overflow:auto;border-radius:6px;font-size:0.8rem}
</style>
</head>
<body>
<h1>Pivote · Catálogo Pelisplushd</h1>
<p>Panel de administración. El scrape nunca corre por cron: solo se lanza aquí o con <code>POST /api/scrape</code>.</p>

<label for="token">Token ADMIN</label>
<input id="token" type="password" placeholder="pega el valor de ADMIN_TOKEN">
<button id="connect">Conectar</button>
<div id="panel" hidden>
  <h2>Scrape manual</h2>
  <div class="row">
    <select id="mode"><option value="full">full</option><option value="lite">lite</option></select>
    <button id="start">Iniciar scrape</button>
  </div>
  <h2>Job actual</h2>
  <pre id="job">Sin job.</pre>
  <div class="row" id="jobActions"></div>
</div>

<script>
var state = { token: null, jobId: null, mode: 'full' };
function el(id){ return document.getElementById(id); }

function api(path, opts) {
  var headers = { 'Content-Type': 'application/json' };
  if (state.token) { headers['Authorization'] = 'Bearer ' + state.token; }
  opts = opts || {};
  var merged = {};
  for (var k in (opts.headers || {})) merged[k] = opts.headers[k];
  for (var k2 in headers) merged[k2] = headers[k2];
  return fetch(path, Object.assign({}, opts, { headers: merged }));
}

el('connect').onclick = function() {
  state.token = el('token').value.trim();
  if (!state.token) { alert('Token requerido'); return; }
  el('connect').textContent = 'Conectado';
  el('panel').hidden = false;
};

el('start').onclick = function() {
  var mode = el('mode').value;
  var body = JSON.stringify({ mode: mode });
  api('/api/scrape', { method: 'POST', body: body })
    .then(function(r){ return r.json().then(function(j){ if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); })
    .then(function(j){ state.jobId = j.jobId; renderJob(); })
    .catch(function(e){ alert('Error: ' + e.message); });
};

function jobUrl() { return '/api/scrape/' + state.jobId; }

function pollJob() {
  if (!state.jobId) return Promise.resolve(null);
  return api(jobUrl(), { method: 'GET' })
    .then(function(r){ return r.json().then(function(j){ if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); })
    .catch(function() { return null; });
}

function renderJob() {
  if (!state.jobId) { el('job').textContent = 'Sin job.'; return; }
  el('job').textContent = 'Consultando estado...';
  pollJob().then(function(j) {
    if (!j || !j.job) return;
    var b = j.job;
    var text = 'jobId: ' + b.jobId + '\\n' +
      'estado: ' + b.status + '\\n' +
      'fase: ' + b.phase + '\\n' +
      'iniciado: ' + b.startedAt + '\\n' +
      'descubiertos: ' + b.discovered.movies + ' películas, ' + b.discovered.series + ' series\\n' +
      'procesados: ' + b.processed.titles + ' títulos, ' + b.processed.episodes + ' episodios\\n' +
      'errores: ' + b.errors;
    if (b.meta) { text += '\\nmeta: ' + JSON.stringify(b.meta.counts); }
    el('job').textContent = text;
    var actions = '';
    if (b.status === 'running') {
      actions += '<button id="cancelBtn">Cancelar</button> ';
    } else if (b.finished) {
      actions += '<button id="resumeBtn">Reanudar</button> ';
    }
    el('jobActions').innerHTML = actions;
    var cancelBtn = el('cancelBtn');
    if (cancelBtn) { cancelBtn.onclick = function(){ api(jobUrl() + '/cancel', { method: 'POST' }).then(function(r){ return r.json(); }).then(function(j){ el('job').textContent = 'Cancelado: ' + j.jobId; }); }; }
    var resumeBtn = el('resumeBtn');
    if (resumeBtn) { resumeBtn.onclick = function(){ api(jobUrl() + '/resume', { method: 'POST' }).then(function(r){ return r.json(); }); renderJob(); }; }
  }).catch(function(){});
}

setInterval(function() { if (state.jobId) renderJob(); }, 2000);
</script>
</body>
</html>`;
