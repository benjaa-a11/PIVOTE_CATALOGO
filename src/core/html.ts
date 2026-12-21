/** Utilidades HTML mínimas y sin dependencias (rápidas en Workers). */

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

/** Convierte un fragmento HTML en texto limpio. Conserva saltos de párrafo. */
export function htmlToText(fragment: string): string {
  return decodeEntities(
    fragment
      .replace(/<br\s*\/?>(?:\s*<br\s*\/?>)*/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Texto en una línea (para títulos y etiquetas). */
export function text1(fragment: string): string {
  return htmlToText(fragment).replace(/\s+/g, ' ').trim();
}

/** Extrae el valor de un atributo del tag de apertura que coincida. */
export function attr(tag: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tag);
  if (!m) return null;
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

/** Escapa un nombre de clase para usarlo como token completo (no prefijo). */
function classToken(className: string): string {
  return `(?<=["\\s])${className}(?=\\s|")`;
}

/** Obtiene el contenido del primer elemento con ese class exacto. */
export function firstByClass(html: string, className: string): string | null {
  const token = classToken(className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(
    `<([a-z]+)([^>]*class="${token}[^"]*"[^>]*)>([\\s\\S]*?)<\\/\\1>`,
    'i',
  );
  const m = re.exec(html);
  return m ? m[3]! : null;
}

/** Extrae todos los elementos con un class dado, devolviendo [tagAbierto, contenido]. */
export function allByClass(html: string, className: string): Array<[string, string]> {
  const token = classToken(className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(
    `<([a-z]+)([^>]*class="${token}[^"]*"[^>]*)>([\\s\\S]*?)<\\/\\1>`,
    'gi',
  );
  const out: Array<[string, string]> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) out.push([`<${m[1]}${m[2]}>`, m[3]!]);
  return out;
}

/** Extrae el valor de un <meta> por property/name. */
export function metaContent(html: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `<meta\\s+(?:property|name|itemprop)="${escaped}"\\s+content="([^"]*)"`,
    'i',
  );
  const m = re.exec(html);
  return m ? decodeEntities(m[1]) : null;
}

/** Normaliza una URL relativa contra el origen. */
export function absoluteUrl(value: string | null | undefined, origin: string): string | null {
  if (!value) return null;
  try {
    return new URL(value, origin).toString();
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
