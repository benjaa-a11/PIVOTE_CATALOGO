/** Parser tolerante del bloque schema.org del sitio. */

export type JsonObject = Record<string, unknown>;

function asObjects(value: unknown): JsonObject[] {
  if (Array.isArray(value)) return value.filter(isObject);
  return isObject(value) ? [value] : [];
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Devuelve todos los nodos @graph (o el documento raíz si no hay grafo). */
export function extractGraph(html: string): JsonObject[] {
  const blocks = [...html.matchAll(/<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)];
  const nodes: JsonObject[] = [];
  for (const block of blocks) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(block[1]);
    } catch {
      continue;
    }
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
    graph.find((node) => {
      const type = node['@type'];
      return type === 'Movie' || type === 'TVSeries' || type === 'VideoObject';
    }) ?? null
  );
}

/** Devuelve todos los nodes de un tipo (ItemList, FAQPage...). */
export function findByType(html: string, type: string): JsonObject[] {
  return extractGraph(html).filter((node) => node['@type'] === type);
}

export function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return [];
}

export function firstString(value: unknown): string | null {
  return strings(value)[0] ?? null;
}
