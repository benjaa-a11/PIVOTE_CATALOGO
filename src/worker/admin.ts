/**
 * Panel admin autocontenido (sin bundler ni frameworks cliente).
 * Se sirve en GET /admin y en GET / cuando el navegador solicita text/html.
 */

import { ADMIN_STYLES } from './admin/styles.ts';
import { ADMIN_BODY } from './admin/template.ts';
import { ADMIN_SCRIPT } from './admin/script.ts';

export const ADMIN_HTML = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pivote · Catalog Studio</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
<script>(function(){try{var t=localStorage.getItem('pivote_theme');if(t==='dark'||(!t&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark');}}catch(e){}})();</script>
<style>${ADMIN_STYLES}</style>
</head>
<body>${ADMIN_BODY}
<script>${ADMIN_SCRIPT}</script>
</body>
</html>`;
