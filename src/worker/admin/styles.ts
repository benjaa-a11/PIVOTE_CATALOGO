/** Estilos del Catalog Studio y panel de administración (60-30-10 neutral slate + cobalt, Light/Dark mode, sin dependencias). */

export const ADMIN_STYLES = `
  :root {
    --bg: #f8fafc;
    --surface: #ffffff;
    --surface-subtle: #f1f5f9;
    --row-hover: #f8fafc;
    --border: #e2e8f0;
    --border-strong: #cbd5e1;
    --border-hover: #94a3b8;
    --ink: #0f172a;
    --ink-secondary: #475569;
    --ink-muted: #64748b;
    --accent: #1d4ed8;
    --accent-hover: #1e40af;
    --accent-soft: #eff6ff;
    --accent-ring: rgba(29, 78, 216, 0.14);
    --ok: #15803d;
    --ok-border: #bbf7d0;
    --ok-soft: #f0fdf4;
    --warn: #b45309;
    --warn-border: #fde68a;
    --warn-soft: #fffbeb;
    --danger: #b91c1c;
    --danger-hover: #991b1b;
    --danger-border: #fecaca;
    --danger-soft: #fef2f2;
    --code-bg: #0f172a;
    --code-ink: #e2e8f0;
    --backdrop: rgba(15, 23, 42, 0.56);
    --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.06);
    --shadow-md: 0 12px 28px rgba(15, 23, 42, 0.12);
    --radius-lg: 12px;
    --radius-md: 8px;
    --radius-sm: 6px;
    --font-sans: 'Plus Jakarta Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;
    --font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --ease: cubic-bezier(0.16, 1, 0.3, 1);
  }

  html.dark {
    --bg: #0b1120;
    --surface: #111827;
    --surface-subtle: #1e293b;
    --row-hover: #172033;
    --border: #243045;
    --border-strong: #334155;
    --border-hover: #475569;
    --ink: #f1f5f9;
    --ink-secondary: #cbd5e1;
    --ink-muted: #94a3b8;
    --accent: #3b82f6;
    --accent-hover: #2563eb;
    --accent-soft: rgba(59, 130, 246, 0.16);
    --accent-ring: rgba(59, 130, 246, 0.28);
    --ok: #4ade80;
    --ok-border: #166534;
    --ok-soft: rgba(22, 101, 52, 0.24);
    --warn: #fbbf24;
    --warn-border: #92400e;
    --warn-soft: rgba(146, 64, 14, 0.24);
    --danger: #f87171;
    --danger-hover: #ef4444;
    --danger-border: #991b1b;
    --danger-soft: rgba(153, 27, 27, 0.26);
    --toast-ok-bg: #0c2918;
    --toast-err-bg: #2e1114;
    --toast-warn-bg: #2b1d0b;
    --code-bg: #090d16;
    --code-ink: #e2e8f0;
    --backdrop: rgba(2, 6, 23, 0.72);
    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.35);
    --shadow-md: 0 16px 36px rgba(0, 0, 0, 0.45);
    color-scheme: dark;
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
    transition: background-color 150ms var(--ease), color 150ms var(--ease);
  }

  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }

  button, input, select, textarea {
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
    gap: 20px;
    position: sticky;
    top: 0;
    height: 100vh;
    overflow-y: auto;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 10px;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--ink);
    white-space: nowrap;
  }

  .brand:hover { text-decoration: none; }

  .brand-mark {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    background: var(--accent);
    color: #ffffff;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 13px;
    font-weight: 700;
    flex-shrink: 0;
  }

  .nav-group-label {
    padding: 0 12px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--ink-muted);
    margin-bottom: 4px;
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
    gap: 8px;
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
    gap: 16px;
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
    white-space: nowrap;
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
    gap: 10px;
    flex-shrink: 0;
  }

  .topbar-meta {
    font-size: 13px;
    color: var(--ink-muted);
    white-space: nowrap;
    margin-right: 4px;
  }

  /* Content workspace */
  .workspace {
    width: 100%;
    max-width: 1240px;
    margin: 0 auto;
    padding: 28px 28px 56px;
    display: flex;
    flex-direction: column;
    gap: 24px;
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

  .panel-compact {
    padding: 18px 20px;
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
    gap: 6px;
    min-height: 38px;
    padding: 8px 14px;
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
    border-color: var(--border-hover);
    text-decoration: none;
  }

  .btn:disabled {
    opacity: 0.48;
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
    color: #ffffff;
  }

  .btn-danger {
    background: var(--surface);
    border-color: var(--danger-border);
    color: var(--danger);
  }

  .btn-danger:hover:not(:disabled) {
    background: var(--danger-soft);
    border-color: var(--danger);
  }

  .btn-danger-solid {
    background: var(--danger);
    border-color: var(--danger);
    color: #ffffff;
  }

  .btn-danger-solid:hover:not(:disabled) {
    background: var(--danger-hover);
    border-color: var(--danger-hover);
  }

  .btn-ghost {
    background: transparent;
    border-color: transparent;
    color: var(--ink-secondary);
  }

  .btn-ghost:hover:not(:disabled) {
    background: var(--surface-subtle);
    border-color: var(--border);
    color: var(--ink);
  }

  .btn-sm {
    min-height: 34px;
    padding: 6px 11px;
    font-size: 13px;
  }

  .btn-xs {
    min-height: 28px;
    padding: 4px 9px;
    font-size: 12px;
    border-radius: var(--radius-sm);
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
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .field-hint {
    font-size: 12px;
    color: var(--ink-muted);
    margin: 0;
  }

  .input, .select, .textarea {
    width: 100%;
    min-height: 38px;
    padding: 8px 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    background: var(--surface);
    color: var(--ink);
    transition: border-color 150ms var(--ease), box-shadow 150ms var(--ease);
  }

  .textarea {
    min-height: 92px;
    resize: vertical;
    line-height: 1.5;
  }

  .input:hover, .select:hover, .textarea:hover { border-color: var(--border-hover); }
  .input:focus, .select:focus, .textarea:focus {
    border-color: var(--accent);
    outline: none;
    box-shadow: 0 0 0 3px var(--accent-ring);
  }

  .input-sm, .select-sm {
    min-height: 34px;
    padding: 6px 10px;
    font-size: 13px;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .row-end {
    display: flex;
    align-items: flex-end;
    gap: 12px;
    flex-wrap: wrap;
  }

  .row-between {
    display: flex;
    align-items: center;
    justify-content: space-between;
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

  .check-inline input[type="checkbox"],
  .row-check {
    width: 16px;
    height: 16px;
    accent-color: var(--accent);
    cursor: pointer;
    margin: 0;
    flex-shrink: 0;
  }

  /* Segmented controls */
  .segmented {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    gap: 2px;
    flex-shrink: 0;
  }

  .seg-btn {
    min-height: 32px;
    padding: 5px 11px;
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
    box-shadow: var(--shadow-sm);
  }

  /* Feedback banners (hairline border all around) */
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
    border-color: var(--danger-border);
    color: var(--danger);
  }

  .notice-ok {
    background: var(--ok-soft);
    border-color: var(--ok-border);
    color: var(--ok);
  }

  .notice-warn {
    background: var(--warn-soft);
    border-color: var(--warn-border);
    color: var(--warn);
  }

  /* Bulk selection bar */
  .bulk-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding: 10px 14px;
    margin-bottom: 14px;
    border: 1px solid var(--accent);
    background: var(--accent-soft);
    border-radius: var(--radius-md);
  }

  .bulk-count {
    font-size: 13px;
    font-weight: 600;
    color: var(--accent);
  }

  /* Catalog Poster Grid View */
  .catalog-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
    gap: 16px;
  }

  .media-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    transition: border-color 150ms var(--ease);
  }

  .media-card:hover {
    border-color: var(--border-hover);
  }

  .media-card.is-selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-ring);
  }

  .media-card-poster-wrap {
    position: relative;
    aspect-ratio: 2 / 3;
    background: var(--surface-subtle);
    border-bottom: 1px solid var(--border);
    overflow: hidden;
  }

  .media-card-poster {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .media-card-fallback {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 16px;
    text-align: center;
    background: linear-gradient(155deg, var(--surface-subtle), var(--bg));
    color: var(--ink-muted);
  }

  .media-card-fallback-code {
    font-family: var(--font-mono);
    font-size: 22px;
    font-weight: 700;
    color: var(--ink-secondary);
    letter-spacing: -0.02em;
  }

  .media-card-check {
    position: absolute;
    top: 8px;
    left: 8px;
    width: 26px;
    height: 26px;
    border-radius: 6px;
    background: var(--surface);
    border: 1px solid var(--border-strong);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .media-card-body {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
  }

  .media-card-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
    line-height: 1.3;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .media-card-meta {
    font-size: 12px;
    color: var(--ink-muted);
    font-variant-numeric: tabular-nums;
  }

  .media-card-actions {
    margin-top: auto;
    padding-top: 8px;
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .media-card-actions .btn {
    flex: 1;
  }

  /* Editor Studio 2-column layout */
  .studio-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 320px;
    gap: 24px;
    align-items: start;
  }

  .studio-main {
    display: flex;
    flex-direction: column;
    gap: 18px;
    min-width: 0;
  }

  .studio-sidebar {
    position: sticky;
    top: 76px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }

  .form-grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
  }

  .form-grid-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
  }

  .form-grid-4 {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
  }

  .genre-picks {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
  }

  .genre-pick-btn {
    padding: 4px 9px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-subtle);
    color: var(--ink-secondary);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: border-color 140ms var(--ease), color 140ms var(--ease), background-color 140ms var(--ease);
  }

  .genre-pick-btn:hover {
    border-color: var(--accent);
    color: var(--accent);
    background: var(--accent-soft);
  }

  /* Tool box inside Editor Studio */
  .tool-box {
    padding: 14px 16px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface-subtle);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .tool-box-title {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }

  .tool-box-desc {
    margin: 0;
    font-size: 12px;
    color: var(--ink-muted);
  }

  /* Server editor rows */
  .server-editor-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .server-editor-row {
    display: grid;
    grid-template-columns: 140px minmax(0, 1fr) 90px 104px auto;
    gap: 8px;
    align-items: center;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg);
  }

  /* Season & Episode Studio editors */
  .season-editor-list {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .season-editor-card {
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface);
    overflow: hidden;
  }

  .season-editor-head {
    padding: 12px 16px;
    background: var(--surface-subtle);
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .season-editor-body {
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .ep-editor-card {
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg);
    overflow: hidden;
  }

  .ep-editor-head {
    padding: 10px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }

  .ep-editor-body {
    padding: 12px;
    border-top: 1px solid var(--border);
    background: var(--surface);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  /* Live Preview Card in Studio sidebar */
  .preview-frame {
    width: 100%;
    aspect-ratio: 2 / 3;
    max-height: 360px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--surface-subtle);
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .preview-frame img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .preview-stats {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    overflow: hidden;
    background: var(--bg);
  }

  .preview-stat {
    padding: 10px 8px;
    text-align: center;
    border-right: 1px solid var(--border);
  }

  .preview-stat:last-child { border-right: 0; }

  .preview-stat-val {
    display: block;
    font-family: var(--font-mono);
    font-size: 16px;
    font-weight: 700;
    color: var(--ink);
  }

  .preview-stat-lbl {
    display: block;
    font-size: 11px;
    color: var(--ink-muted);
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
    border-color: var(--ok-border);
    background: var(--ok-soft);
  }

  .step-item[data-state="error"] {
    border-color: var(--danger-border);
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
    padding: 10px 12px;
    background: var(--surface-subtle);
    color: var(--ink-secondary);
    font-weight: 600;
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
  }

  td {
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
    color: var(--ink);
    vertical-align: middle;
  }

  tr:last-child td { border-bottom: 0; }
  tbody tr:hover td { background: var(--row-hover); }

  .col-check { width: 38px; text-align: center; }
  .col-num { text-align: right; font-family: var(--font-mono); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .col-actions { text-align: right; white-space: nowrap; }

  .action-group {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }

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
    max-width: 300px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Semantic inline text states */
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
    background: var(--code-bg);
    color: var(--code-ink);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.55;
    overflow: auto;
    max-height: 420px;
    white-space: pre;
  }

  .code-editor {
    width: 100%;
    min-height: 420px;
    padding: 16px;
    background: var(--code-bg);
    color: var(--code-ink);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.55;
    resize: vertical;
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

  /* Modals */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: var(--backdrop);
    z-index: 50;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }

  .modal-dialog {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-md);
    width: 100%;
    max-width: 840px;
    max-height: 88vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .confirm-dialog {
    max-width: 440px;
  }

  .vix-dialog {
    max-width: 960px;
  }

  .vix-controls {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .vix-hub-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }

  .genre-pick-btn.is-active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }

  .vix-results-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(172px, 1fr));
    gap: 14px;
  }

  .vix-card {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    transition: border-color 150ms var(--ease);
  }

  .vix-card:hover {
    border-color: var(--border-hover);
  }

  .vix-card-poster-wrap {
    aspect-ratio: 2 / 3;
    background: var(--surface-subtle);
    border-bottom: 1px solid var(--border);
    overflow: hidden;
  }

  .vix-card-body {
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex: 1;
  }

  .vix-card-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
    line-height: 1.3;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .vix-card-meta {
    font-size: 12px;
    color: var(--ink-muted);
    font-variant-numeric: tabular-nums;
  }

  .vix-card-actions {
    margin-top: auto;
    padding-top: 8px;
    border-top: 1px solid var(--border);
    display: flex;
    gap: 6px;
  }

  .vix-card-actions .btn {
    flex: 1;
    padding: 4px 6px;
  }

  .modal-head {
    padding: 16px 22px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    flex-wrap: wrap;
  }

  .modal-body {
    padding: 22px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .modal-foot {
    padding: 14px 22px;
    border-top: 1px solid var(--border);
    background: var(--surface-subtle);
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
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

  /* Toast notifications */
  .toast-stack {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 70;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 380px;
    pointer-events: none;
  }

  .toast {
    pointer-events: auto;
    padding: 12px 14px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--ink);
    box-shadow: var(--shadow-md);
    font-size: 13px;
    font-weight: 500;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .toast-ok { border-color: var(--ok-border); background: var(--toast-ok-bg, var(--ok-soft)); color: var(--ok); }
  .toast-error { border-color: var(--danger-border); background: var(--toast-err-bg, var(--danger-soft)); color: var(--danger); }
  .toast-warn { border-color: var(--warn-border); background: var(--toast-warn-bg, var(--warn-soft)); color: var(--warn); }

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

  /* Tablet / Narrow desktop */
  @media (max-width: 1080px) {
    .studio-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .studio-sidebar {
      position: static;
    }
    .server-editor-row {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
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
      box-shadow: var(--shadow-md);
    }

    .sidebar.is-open {
      display: flex;
    }

    .menu-toggle { display: inline-flex; }

    .topbar { padding: 0 14px; gap: 8px; }
    .topbar-meta { display: none; }
    .hide-mobile { display: none !important; }

    .workspace { padding: 18px 14px 44px; gap: 18px; }
    .panel { padding: 16px 14px; }

    .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .kpi-cell { border-bottom: 1px solid var(--border); padding: 14px; }
    .kpi-cell:nth-child(2n) { border-right: 0; }
    .kpi-cell:nth-last-child(-n+2) { border-bottom: 0; }

    .stepper { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .job-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .meter-list { grid-template-columns: minmax(0, 1fr); }
    .api-grid { grid-template-columns: minmax(0, 1fr); }
    .detail-hero { grid-template-columns: minmax(0, 1fr); }
    .kv-grid { grid-template-columns: minmax(0, 1fr); }
    .form-grid-2, .form-grid-3, .form-grid-4 { grid-template-columns: minmax(0, 1fr); }
    .catalog-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .server-editor-row { grid-template-columns: minmax(0, 1fr); }

    .toast-stack { left: 14px; right: 14px; bottom: 14px; max-width: none; }
    .btn, .input, .select, .nav-btn { min-height: 40px; }
    .btn-xs { min-height: 34px; }
  }

  @media (max-width: 600px) {
    .breadcrumb-root { display: none; }
    .topbar .btn-sm { padding: 6px 10px; font-size: 12px; min-height: 36px; }
    .menu-toggle { min-height: 36px; padding: 0 9px; font-size: 13px; }
    .catalog-grid { grid-template-columns: minmax(0, 1fr); }
    .vix-results-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .modal-backdrop { padding: 10px; }
    .modal-head, .modal-body { padding: 14px; }
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      transition-duration: 0.01ms !important;
      animation-duration: 0.01ms !important;
    }
  }
`;
