/** Utilidades HTML mínimas, tolerantes y sin dependencias (rápidas en Workers y Node). */

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–',
  mdash: '—', hellip: '…', acute: '´', laquo: '«', raquo: '»', lsquo: '‘',
  rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', copy: '©',
  reg: '®', trade: '™', euro: '€', deg: '°', plusmn: '±', times: '×',
  divide: '÷', frac12: '½', sup2: '²', sup3: '³', para: '¶', sect: '§',
  iexcl: '¡', iquest: '¿', cent: '¢', pound: '£', yen: '¥', curren: '¤',
  micro: 'µ', not: '¬', shy: '', macr: '¯', braceleft: '{', braceright: '}',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', yacute: 'ý',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Yacute: 'Ý',
  agrave: 'à', egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  Agrave: 'À', Egrave: 'È', Igrave: 'Ì', Ograve: 'Ò', Ugrave: 'Ù',
  acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û',
  Acirc: 'Â', Ecirc: 'Ê', Icirc: 'Î', Ocirc: 'Ô', Ucirc: 'Û',
  auml: 'ä', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü', yuml: 'ÿ',
  Auml: 'Ä', Euml: 'Ë', Iuml: 'Ï', Ouml: 'Ö', Uuml: 'Ü',
  atilde: 'ã', ntilde: 'ñ', otilde: 'õ',
  Atilde: 'Ã', Ntilde: 'Ñ', Otilde: 'Õ',
  ccedil: 'ç', Ccedil: 'Ç', szlig: 'ß', aelig: 'æ', AElig: 'Æ',
  oelig: 'œ', OElig: 'Œ',
};

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);

/** Decodifica entidades HTML nombradas y numéricas. */
export function decodeEntities(input: string): string {
  if (!input || input.indexOf('&') === -1) return input;
  return input.replace(/&(#x[0-9a-f]+|#\d+|[A-Za-z][A-Za-z0-9]{1,9});?/gi, (full, token: string) => {
    if (token[0] === '#') {
      const hex = token[1]?.toLowerCase() === 'x';
      const code = hex
        ? Number.parseInt(token.slice(2), 16)
        : Number.parseInt(token.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return full;
      try { return String.fromCodePoint(code); } catch { return full; }
    }
    return NAMED[token] ?? NAMED[token.toLowerCase()] ?? full;
  });
}

/** Convierte un fragmento HTML en texto limpio. Conserva saltos de párrafo y elimina scripts/estilos. */
export function htmlToText(fragment: string): string {
  if (!fragment) return '';
  return decodeEntities(
    fragment
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<br\s*\/?>(?:\s*<br\s*\/?>)*/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Texto en una línea (para títulos y etiquetas). */
export function text1(fragment: string): string {
  if (!fragment) return '';
  return htmlToText(fragment).replace(/\s+/g, ' ').trim();
}

/** Extrae el valor de un atributo del tag de apertura que coincida. */
export function attr(tag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[\\s<])${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tag);
  if (!m) return null;
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

/** Encuentra el índice de cierre balanceado para un elemento HTML que empieza justo después de su tag de apertura. */
function findBalancedClose(html: string, tagName: string, contentStart: number): { end: number; next: number } | null {
  if (VOID_TAGS.has(tagName.toLowerCase())) {
    return { end: contentStart, next: contentStart };
  }
  const tagRe = new RegExp(`<(\\/)?${tagName}\\b[^>]*>`, 'gi');
  tagRe.lastIndex = contentStart;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html))) {
    const isClose = Boolean(match[1]);
    const isSelfClosing = !isClose && /\/\s*>$/.test(match[0]);
    if (isSelfClosing) continue;
    depth += isClose ? -1 : 1;
    if (depth === 0) {
      return { end: match.index, next: tagRe.lastIndex };
    }
  }
  return null;
}

function hasClassToken(tag: string, className: string): boolean {
  const cls = attr(tag, 'class');
  if (!cls) return false;
  const tokens = cls.trim().split(/\s+/);
  return tokens.includes(className);
}

/** Obtiene el contenido del primer elemento con ese class exacto (soporta anidación y comillas simples/dobles). */
export function firstByClass(html: string, className: string): string | null {
  if (!html || !className) return null;
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRe = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*\\bclass\\s*=\\s*(?:"[^"]*\\b${escaped}\\b[^"]*"|'[^']*\\b${escaped}\\b[^']*')[^>]*>`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(html))) {
    const openTag = m[0];
    if (!hasClassToken(openTag, className)) continue;
    const tagName = m[1]!;
    const contentStart = m.index + openTag.length;
    const closed = findBalancedClose(html, tagName, contentStart);
    if (closed) return html.slice(contentStart, closed.end);
  }
  return null;
}

/** Extrae todos los elementos con un class dado (con balanceo de tags), devolviendo [tagAbierto, contenido]. */
export function allByClass(html: string, className: string): Array<[string, string]> {
  if (!html || !className) return [];
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRe = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*\\bclass\\s*=\\s*(?:"[^"]*\\b${escaped}\\b[^"]*"|'[^']*\\b${escaped}\\b[^']*')[^>]*>`, 'gi');
  const out: Array<[string, string]> = [];
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(html))) {
    const openTag = m[0];
    if (!hasClassToken(openTag, className)) continue;
    const tagName = m[1]!;
    const contentStart = m.index + openTag.length;
    const closed = findBalancedClose(html, tagName, contentStart);
    if (!closed) continue;
    out.push([openTag, html.slice(contentStart, closed.end)]);
    openRe.lastIndex = closed.next;
  }
  return out;
}

/** Extrae el valor de un <meta> por property/name/itemprop independientemente del orden de atributos o comillas. */
export function metaContent(html: string, key: string): string | null {
  if (!html || !key) return null;
  const target = key.toLowerCase();
  const re = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const id = (attr(tag, 'property') ?? attr(tag, 'name') ?? attr(tag, 'itemprop') ?? '').toLowerCase();
    if (id === target) {
      const content = attr(tag, 'content');
      if (content !== null) return content;
    }
  }
  return null;
}

/** Normaliza una URL relativa contra el origen. */
export function absoluteUrl(value: string | null | undefined, origin = 'https://pelisplushd.bz'): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || /^javascript:/i.test(trimmed)) return null;
  try {
    return new URL(trimmed, origin).toString();
  } catch {
    return null;
  }
}

/** Normaliza texto para búsquedas insensibles a mayúsculas y acentos. */
export function normalizeSearch(value: string): string {
  return value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Hash FNV-1a de 32 bits en hexadecimal (trazabilidad ligera, no seguridad). */
export function shortHash(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
