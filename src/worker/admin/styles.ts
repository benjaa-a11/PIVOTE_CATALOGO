/** Estilos del panel de administración (60-30-10 neutral slate + cobalt, sin dependencias). */

export const ADMIN_STYLES = `
  :root {
    --bg: #f8fafc;
    --surface: #ffffff;
    --surface-subtle: #f1f5f9;
    --border: #e2e8f0;
    --border-strong: #cbd5e1;
    --ink: #0f172a;
    --ink-secondary: #475569;
    --ink-muted: #64748b;
    --accent: #1d4ed8;
    --accent-hover: #1e40af;
    --accent-soft: #eff6ff;
    --ok: #15803d;
    --ok-soft: #f0fdf4;
    --warn: #b45309;
    --warn-soft: #fffbeb;
    --danger: #b91c1c;
    --danger-hover: #991b1b;
    --danger-soft: #fef2f2;
    --radius-lg: 12px;
    --radius-md: 8px;
    --radius-sm: 6px;
    --font-sans: 'Plus Jakarta Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;
    --font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --ease: cubic-bezier(0.16, 1, 0.3, 1);
  }

  * { box-sizing: border-box; }
  [hidden] { display: none !important; }

  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 14px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }

  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }

  button, input, select {
    font-family: inherit;
    font-size: 14px;
  }

  :focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .mono, code, pre, .num {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
  }

  .tabular { font-variant-numeric: tabular-nums; }

  /* Shell layout */
  .app-shell {
    display: grid;
    grid-template-columns: 248px minmax(0, 1fr);
    min-height: 100vh;
  }

  .sidebar {
    background: var(--surface);
    border-right: 1px solid var(--border);
    padding: 20px 16px;
    display: flex;
    flex-direction: column;
    gap: 24px;
    position: sticky;
    top: 0;
    height: 100vh;
    overflow-y: auto;
  }

  .brand {
    display: flex;
    align-items: center;
    padding: 4px 10px;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--ink);
    white-space: nowrap;
  }

  .nav-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .nav-btn {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    min-height: 40px;
    padding: 8px 12px;
    border: 0;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--ink-secondary);
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 150ms var(--ease), color 150ms var(--ease);
  }

  .nav-btn:hover {
    background: var(--surface-subtle);
    color: var(--ink);
  }

  .nav-btn[aria-current="page"] {
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }

  .nav-count {
    font-family: var(--font-mono);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--ink-muted);
  }

  .nav-btn[aria-current="page"] .nav-count {
    color: var(--accent);
  }

  .sidebar-footer {
    margin-top: auto;
    padding: 12px 10px 0;
    border-top: 1px solid var(--border);
    font-size: 12px;
    color: var(--ink-muted);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .main-col {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  /* Top bar */
  .topbar {
    height: 56px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    padding: 0 28px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    position: sticky;
    top: 0;
    z-index: 20;
  }

  .topbar-left {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }

  .menu-toggle {
    display: none;
    align-items: center;
    justify-content: center;
    min-width: 40px;
    min-height: 40px;
    padding: 0 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface);
    color: var(--ink);
    cursor: pointer;
  }

  .breadcrumb {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    color: var(--ink-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .breadcrumb-current {
    color: var(--ink);
    font-weight: 600;
  }

  .topbar-right {
    display: flex;
    align-items: center;
    gap: 16px;
    flex-shrink: 0;
  }

  .topbar-meta {
    font-size: 13px;
    color: var(--ink-secondary);
    white-space: nowrap;
  }

  /* Content workspace */
  .workspace {
    width: 100%;
    max-width: 1120px;
    margin: 0 auto;
    padding: 28px 28px 48px;
    display: flex;
    flex-direction: column;
    gap: 28px;
  }

  .page-head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }

  .page-title {
    margin: 0;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--ink);
    text-wrap: balance;
  }

  .page-sub {
    margin: 6px 0 0;
    font-size: 14px;
    color: var(--ink-secondary);
    max-width: 68ch;
  }

  .meta-line {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 13px;
    color: var(--ink-muted);
  }

  /* Flat single-elevation surfaces */
  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 24px;
  }

  .panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    margin-bottom: 16px;
  }

  .panel-title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--ink);
  }

  .panel-desc {
    margin: 4px 0 0;
    font-size: 13px;
    color: var(--ink-muted);
  }

  .divider {
    height: 1px;
    background: var(--border);
    margin: 20px 0;
  }

  /* KPI strip */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }

  .kpi-cell {
    padding: 20px 22px;
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .kpi-cell:last-child { border-right: 0; }

  .kpi-label {
    font-size: 13px;
    color: var(--ink-muted);
    font-weight: 500;
  }

  .kpi-value {
    font-family: var(--font-mono);
    font-size: 26px;
    font-weight: 700;
    line-height: 1.2;
    color: var(--ink);
    font-variant-numeric: tabular-nums;
  }

  .kpi-note {
    font-size: 12px;
    color: var(--ink-muted);
  }

  /* Controls & Buttons */
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 40px;
    padding: 8px 16px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--ink);
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background-color 150ms var(--ease), border-color 150ms var(--ease), color 150ms var(--ease);
  }

  .btn:hover:not(:disabled) {
    background: var(--surface-subtle);
    border-color: #94a3b8;
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .btn-primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #ffffff;
  }

  .btn-primary:hover:not(:disabled) {
    background: var(--accent-hover);
    border-color: var(--accent-hover);
  }

  .btn-danger {
    background: var(--surface);
    border-color: #fca5a5;
    color: var(--danger);
  }

  .btn-danger:hover:not(:disabled) {
    background: var(--danger-soft);
    border-color: var(--danger);
  }

  .btn-sm {
    min-height: 34px;
    padding: 6px 12px;
    font-size: 13px;
  }

  .field-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .field-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }

  .input, .select {
    min-height: 40px;
    padding: 8px 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    background: var(--surface);
    color: var(--ink);
    transition: border-color 150ms var(--ease);
  }

  .input:hover, .select:hover { border-color: #94a3b8; }
  .input:focus, .select:focus { border-color: var(--accent); outline: none; box-shadow: 0 0 0 3px rgba(29, 78, 216, 0.12); }

  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }

  .row-end {
    display: flex;
    align-items: flex-end;
    gap: 12px;
    flex-wrap: wrap;
  }

  .check-inline {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 500;
    color: var(--ink);
    cursor: pointer;
    user-select: none;
  }

  .check-inline input[type="checkbox"] {
    width: 16px;
    height: 16px;
    accent-color: var(--accent);
    cursor: pointer;
    margin: 0;
  }

  /* Segmented controls (interactive filter buttons) */
  .segmented {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    gap: 2px;
  }

  .seg-btn {
    min-height: 34px;
    padding: 6px 12px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--ink-secondary);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 150ms var(--ease), color 150ms var(--ease);
  }

  .seg-btn[aria-pressed="true"] {
    background: var(--surface);
    color: var(--ink);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
  }

  /* Feedback banners (all-around hairline, never thick left stripe) */
  .notice {
    padding: 12px 14px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--surface-subtle);
    color: var(--ink-secondary);
    font-size: 13px;
  }

  .notice-error {
    background: var(--danger-soft);
    border-color: #fecaca;
    color: var(--danger);
  }

  .notice-ok {
    background: var(--ok-soft);
    border-color: #bbf7d0;
    color: var(--ok);
  }

  .notice-warn {
    background: var(--warn-soft);
    border-color: #fde68a;
    color: var(--warn);
  }

  /* Phase stepper */
  .stepper {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
    margin: 16px 0;
  }

  .step-item {
    padding: 12px 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .step-item[data-state="active"] {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .step-item[data-state="done"] {
    border-color: #bbf7d0;
    background: var(--ok-soft);
  }

  .step-item[data-state="error"] {
    border-color: #fecaca;
    background: var(--danger-soft);
  }

  .step-num {
    font-size: 12px;
    color: var(--ink-muted);
    font-family: var(--font-mono);
  }

  .step-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }

  .step-state {
    font-size: 12px;
    color: var(--ink-secondary);
  }

  /* Structured Job Monitor */
  .job-progress {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 14px 0 4px;
  }

  .job-progress-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 13px;
    color: var(--ink-secondary);
  }

  .job-progress-pct {
    font-family: var(--font-mono);
    font-weight: 600;
    color: var(--ink);
    font-variant-numeric: tabular-nums;
  }

  .job-progress-track {
    height: 8px;
    border-radius: 99px;
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    overflow: hidden;
  }

  .job-progress-fill {
    height: 100%;
    width: 0%;
    border-radius: 99px;
    background: var(--accent);
    transition: width 260ms var(--ease), background-color 200ms var(--ease);
  }

  .job-progress-fill[data-status="complete"] { background: var(--ok); }
  .job-progress-fill[data-status="cancelled"] { background: var(--warn); }
  .job-progress-fill[data-status="error"] { background: var(--danger); }

  .job-metrics {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
    margin-top: 12px;
  }

  .job-metric {
    padding: 12px 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .job-metric-label {
    font-size: 12px;
    color: var(--ink-muted);
    font-weight: 500;
  }

  .job-metric-value {
    font-family: var(--font-mono);
    font-size: 15px;
    font-weight: 600;
    color: var(--ink);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .job-metric-sub {
    font-size: 12px;
    color: var(--ink-secondary);
    font-variant-numeric: tabular-nums;
  }

  .job-footer-meta {
    margin-top: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px 16px;
    font-size: 12px;
    color: var(--ink-muted);
  }

  /* Data grid / tables */
  .table-wrap {
    width: 100%;
    overflow-x: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }

  th {
    text-align: left;
    padding: 10px 14px;
    background: var(--surface-subtle);
    color: var(--ink-secondary);
    font-weight: 600;
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
  }

  td {
    padding: 10px 14px;
    border-bottom: 1px solid var(--border);
    color: var(--ink);
    vertical-align: middle;
  }

  tr:last-child td { border-bottom: 0; }

  tbody tr:hover td { background: #f8fafc; }

  .col-num { text-align: right; font-family: var(--font-mono); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .col-actions { text-align: right; white-space: nowrap; }

  .title-cell {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 220px;
  }

  .poster-thumb {
    width: 34px;
    height: 48px;
    border-radius: 4px;
    object-fit: cover;
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    flex-shrink: 0;
  }

  .poster-fallback {
    width: 34px;
    height: 48px;
    border-radius: 4px;
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    color: var(--ink-muted);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .title-name {
    font-weight: 600;
    color: var(--ink);
    display: block;
  }

  .title-slug {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink-muted);
    display: block;
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Semantic inline text states (no pill capsules) */
  .state-running { color: var(--accent); font-weight: 600; }
  .state-complete { color: var(--ok); font-weight: 600; }
  .state-cancelled { color: var(--warn); font-weight: 600; }
  .state-error { color: var(--danger); font-weight: 600; }
  .state-idle { color: var(--ink-muted); font-weight: 500; }

  /* Coverage meters */
  .meter-list {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px 28px;
  }

  .meter-row {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .meter-head {
    display: flex;
    justify-content: space-between;
    font-size: 13px;
  }

  .meter-track {
    height: 8px;
    border-radius: 4px;
    background: var(--surface-subtle);
    overflow: hidden;
  }

  .meter-fill {
    height: 100%;
    background: var(--accent);
    border-radius: 4px;
    transition: width 200ms var(--ease);
  }

  /* Code / JSON viewer */
  .code-box {
    margin: 0;
    padding: 16px;
    background: #0f172a;
    color: #e2e8f0;
    border-radius: var(--radius-md);
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.55;
    overflow: auto;
    max-height: 420px;
    white-space: pre;
  }

  .inline-code {
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    padding: 2px 6px;
    border-radius: 4px;
    font-size: 12px;
    color: var(--ink);
  }

  /* Empty state */
  .empty-state {
    padding: 40px 24px;
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    color: var(--ink-secondary);
  }

  .empty-title {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    color: var(--ink);
  }

  /* Two-column split for API tester */
  .api-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr);
    gap: 20px;
    align-items: start;
  }

  .endpoint-list {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    overflow: hidden;
  }

  .endpoint-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
  }

  .endpoint-item:last-child { border-bottom: 0; }

  .endpoint-path {
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink);
    font-weight: 600;
  }

  .endpoint-desc {
    font-size: 12px;
    color: var(--ink-muted);
    display: block;
    margin-top: 2px;
  }

  /* Detail modal */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(15, 23, 42, 0.52);
    z-index: 50;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }

  .modal-backdrop[hidden] { display: none; }

  .modal-dialog {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    width: 100%;
    max-width: 820px;
    max-height: 88vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .modal-head {
    padding: 18px 24px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }

  .modal-body {
    padding: 24px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .detail-hero {
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr);
    gap: 20px;
    align-items: start;
  }

  .detail-poster {
    width: 120px;
    height: 174px;
    object-fit: cover;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--surface-subtle);
  }

  .detail-poster-fallback {
    width: 120px;
    height: 174px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--surface-subtle);
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--font-mono);
    font-size: 13px;
    color: var(--ink-muted);
  }

  .kv-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px 24px;
    font-size: 13px;
  }

  .kv-label { color: var(--ink-muted); display: block; font-size: 12px; }
  .kv-val { color: var(--ink); font-weight: 500; }

  .season-block {
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    overflow: hidden;
  }

  .season-block summary {
    padding: 10px 14px;
    background: var(--surface-subtle);
    font-weight: 600;
    cursor: pointer;
    list-style: none;
  }

  .season-block summary::-webkit-details-marker { display: none; }

  .ep-list {
    padding: 8px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .ep-item {
    border-bottom: 1px solid var(--border);
    padding: 8px 0;
  }

  .ep-item:last-child { border-bottom: 0; }

  .ep-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 13px;
    flex-wrap: wrap;
  }

  .ep-meta {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }

  .ep-servers-box {
    margin-top: 10px;
    padding-top: 8px;
  }

  .srv-host {
    display: block;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-muted);
    margin-top: 1px;
  }

  .srv-lang {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 600;
    color: var(--ink);
    white-space: nowrap;
  }

  .srv-kind-stream { color: var(--accent); font-weight: 600; font-size: 12px; white-space: nowrap; }
  .srv-kind-download { color: var(--ink-secondary); font-weight: 500; font-size: 12px; white-space: nowrap; }

  .srv-url-cell {
    font-family: var(--font-mono);
    font-size: 12px;
    word-break: break-all;
    max-width: 340px;
  }

  .srv-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }

  /* Pagination */
  .pagination {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 16px;
    flex-wrap: wrap;
    font-size: 13px;
    color: var(--ink-secondary);
  }

  .view-panel {
    display: flex;
    flex-direction: column;
    gap: 24px;
  }

  /* Mobile responsive */
  @media (max-width: 900px) {
    .app-shell {
      grid-template-columns: minmax(0, 1fr);
    }

    .sidebar {
      display: none;
      position: fixed;
      inset: 56px 0 auto 0;
      height: auto;
      max-height: calc(100vh - 56px);
      z-index: 30;
      border-right: 0;
      border-bottom: 1px solid var(--border);
      box-shadow: 0 12px 24px rgba(15, 23, 42, 0.08);
    }

    .sidebar.is-open {
      display: flex;
    }

    .menu-toggle { display: inline-flex; }

    .topbar { padding: 0 16px; gap: 12px; }
    .topbar-meta { display: none; }

    .workspace { padding: 20px 16px 36px; gap: 20px; }
    .panel { padding: 18px 16px; }

    .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .kpi-cell { border-bottom: 1px solid var(--border); padding: 16px; }
    .kpi-cell:nth-child(2n) { border-right: 0; }
    .kpi-cell:nth-last-child(-n+2) { border-bottom: 0; }

    .stepper { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .job-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .meter-list { grid-template-columns: minmax(0, 1fr); }
    .api-grid { grid-template-columns: minmax(0, 1fr); }
    .detail-hero { grid-template-columns: minmax(0, 1fr); }
    .kv-grid { grid-template-columns: minmax(0, 1fr); }

    .btn, .input, .select, .nav-btn { min-height: 44px; }
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      transition-duration: 0.01ms !important;
      animation-duration: 0.01ms !important;
    }
  }
`;
