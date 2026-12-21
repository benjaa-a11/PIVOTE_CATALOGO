/** Parser tolerante del bloque schema.org del sitio. */

export type JsonObject = Record<string, unknown>;

function asObjects(value: unknown): JsonObject[] {
  if (Array.isArray(value)) return value.filter(isObject);
  return isObject(value) ? [value] : [];
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasType(node: JsonObject, targets: readonly string[]): boolean {
  const type = node['@type'];
  if (typeof type === 'string') return targets.includes(type);
  if (Array.isArray(type)) {
    return type.some((t) => typeof t === 'string' && targets.includes(t));
  }
  return false;
}

function tryParseJsonLd(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fallback: limpia caracteres de control crudos y comas colgantes frecuentes en HTML real
    try {
      const cleaned = trimmed
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
        .replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }
}

/** Devuelve todos los nodos @graph (o el documento raíz si no hay grafo). */
export function extractGraph(html: string): JsonObject[] {
  const blocks = [...html.matchAll(/<script\b[^>]*type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json')[^>]*>([\s\S]*?)<\/script>/gi)];
  const nodes: JsonObject[] = [];
  for (const block of blocks) {
    const parsed = tryParseJsonLd(block[1] ?? '');
    if (!parsed) continue;
    if (Array.isArray(parsed)) nodes.push(...asObjects(parsed));
    else if (isObject(parsed)) {
      if (Array.isArray(parsed['@graph'])) nodes.push(...asObjects(parsed['@graph']));
      else nodes.push(parsed);
    }
  }
  return nodes;
}

/** Busca el nodo principal Movie / TVSeries en el grafo. */
export function findMainEntity(html: string): JsonObject | null {
  const graph = extractGraph(html);
  return (
    graph.find((node) => hasType(node, ['Movie', 'TVSeries']))
    ?? graph.find((node) => hasType(node, ['VideoObject']))
    ?? null
  );
}

/** Devuelve todos los nodos de un tipo (ItemList, FAQPage...). */
export function findByType(html: string, type: string): JsonObject[] {
  return extractGraph(html).filter((node) => hasType(node, [type]));
}

export function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return [];
}

export function firstString(value: unknown): string | null {
  return strings(value)[0] ?? null;
}
