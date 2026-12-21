import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseDetail, parseListPage, parseEpisodePayload, typeFromUrl } from '../src/core/parse.ts';

const fixture = (name) => fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

test('excluye anime y acepta solo películas y series', () => {
  assert.equal(typeFromUrl('https://pelisplushd.bz/pelicula/foo-AbCd12'), 'movie');
  assert.equal(typeFromUrl('https://pelisplushd.bz/serie/foo-AbCd12'), 'series');
  assert.equal(typeFromUrl('https://pelisplushd.bz/anime/foo-AbCd12'), null);
});

test('extrae listado completo y paginación', () => {
  const result = parseListPage(fixture('peliculas_list.html'), 'https://pelisplushd.bz/peliculas?page=1');
  assert.equal(result.items.length, 24);
  assert.equal(result.maxPage, 675);
  assert.ok(result.items.every((i) => i.poster?.startsWith('https://image.tmdb.org/')));
  assert.ok(result.items.some((i) => i.ratingValue === 7));
});

test('extrae ficha de película con todos los metadatos', () => {
  const detail = parseDetail(fixture('movie_xibalba.html'), 'https://pelisplushd.bz/pelicula/xibalba-mR0Mnn');
  assert.equal(detail.id, 22901);
  assert.equal(detail.title, 'Xibalba');
  assert.equal(detail.originalTitle, 'Curse of the Mayans');
  assert.equal(detail.rating.value, 4);
  assert.equal(detail.views, 397);
  assert.equal(detail.genres.length, 2);
  assert.equal(detail.cast.length, 8);
  assert.equal(detail.productionCompanies.length, 1);
  assert.ok(detail.synopsis.length > 500);
  assert.ok(detail.trailer.youtubeId);
  assert.equal(detail.servers[0].name, 'Embed69');
});

test('extrae temporadas y episodios de una serie', () => {
  const detail = parseDetail(fixture('series_dexter.html'), 'https://pelisplushd.bz/serie/dexter-resurreccion');
  assert.equal(detail.seasons.length, 2);
  assert.equal(detail.episodesCount, 18);
  assert.equal(detail.seasons[0].episodes[0].title, 'Un corazón que late');
  assert.match(detail.seasons[1].episodes[0].url, /#s2-e1$/);
});

test('convierte duración ISO 8601 a minutos si la fuente la publica', () => {
  const html = `<script type="application/ld+json">{"@type":"Movie","name":"Prueba","duration":"PT1H52M"}</script>
    <h1 class="fiche-title">Prueba</h1><span data-views-item="1">1</span>`;
  const detail = parseDetail(html, 'https://pelisplushd.bz/pelicula/prueba-AbCd12');
  assert.equal(detail.duration, 112);
});

test('normaliza la respuesta JSON de episodios', () => {
  const payload = parseEpisodePayload(
    JSON.parse(fixture('episode.json')),
    'https://pelisplushd.bz/serie/mas-alla-de-la-sociedad-szWpKH',
  );
  assert.equal(payload.title, 'Episodio 1');
  assert.equal(payload.servers[0].url, 'https://embed69.org/f/tt43659288-1x01/');
  assert.equal(payload.premiere, true);
});

test('extrae contenedores con etiquetas anidadas, meta invertidos y limpia scripts/estilos', async () => {
  const { firstByClass, allByClass, metaContent, htmlToText, absoluteUrl } = await import('../src/core/html.ts');
  const html = `
    <meta content="Título OG" property="og:title">
    <meta content='Sinopsis meta' name='description'>
    <div class='fiche-description'><p>Primera <b>línea</b></p><div class="inner">Segunda línea</div><script>alert(1)</script><style>.x{}</style><!-- oculto --></div>
    <div class="fiche-description"><div>Otra</div></div>
  `;
  assert.equal(metaContent(html, 'og:title'), 'Título OG');
  assert.equal(metaContent(html, 'description'), 'Sinopsis meta');
  const first = firstByClass(html, 'fiche-description');
  assert.match(first, /Segunda línea/);
  assert.equal(allByClass(html, 'fiche-description').length, 2);
  assert.equal(htmlToText(first), 'Primera línea\nSegunda línea');
  assert.equal(absoluteUrl('javascript:void(0)'), null);
  assert.equal(absoluteUrl('//cdn.example.com/p.jpg'), 'https://cdn.example.com/p.jpg');
});

test('tolera JSON-LD con comillas simples, comas finales, @type en array y fallbacks de rating/género/tráiler', () => {
  const html = `
    <meta content="Sinopsis desde meta" name="description">
    <script type='application/ld+json'>
      {"@type":["Movie"],"name":"Película Tolerante","genre":["Acción","Drama"],"aggregateRating":{"ratingValue":"8.4"},"trailer":{"embedUrl":"https://youtu.be/dQw4w9WgXcQ"},}
    </script>
    <h1 class="fiche-title">Película Tolerante</h1>
    <a href="#option1">Srv1</a>
    <script>
      video[1] = 'https://embed.example/1';
      video[2] = 'https://embed.example/1';
      video[3] = 'javascript:evil()';
    </script>
  `;
  const detail = parseDetail(html, 'https://pelisplushd.bz/pelicula/pelicula-%ZZ-tolerante');
  assert.equal(detail.slug, 'pelicula-%ZZ-tolerante');
  assert.equal(detail.synopsis, 'Sinopsis desde meta');
  assert.equal(detail.rating.value, 8.4);
  assert.equal(detail.rating.source, 'imdb');
  assert.deepEqual(detail.genres.map((g) => g.name), ['Acción', 'Drama']);
  assert.equal(detail.trailer.youtubeId, 'dQw4w9WgXcQ');
  assert.equal(detail.servers.length, 1);
  assert.equal(detail.servers[0].name, 'Srv1');
  assert.equal(detail.servers[0].url, 'https://embed.example/1');
});

test('deduplica tarjetas en listados y soporta lazy data-src para pósters', () => {
  const html = `
    <a class="Posters-link" href="/pelicula/demo-uno-123">
      <img data-src="/img/demo1.jpg" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
      <p>VER Demo Uno (2025) Online Gratis</p>
    </a>
    <a class="Posters-link" href="/pelicula/demo-uno-123">
      <img data-src="/img/demo1.jpg">
      <p>Demo Uno (2025)</p>
    </a>
    <a class="Posters-link" href="/anime/ignorar-999">
      <p>Anime (2025)</p>
    </a>
  `;
  const list = parseListPage(html, 'https://pelisplushd.bz/peliculas?page=1');
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].title, 'Demo Uno');
  assert.equal(list.items[0].poster, 'https://pelisplushd.bz/img/demo1.jpg');
  assert.equal(list.items[0].year, 2025);
});

test('parseEpisodePayload limpia HTML, deduplica servidores y parsea duración ISO', () => {
  const ep = parseEpisodePayload({
    success: true,
    data: {
      hash: '#s2-e3',
      episode: {
        season: 2,
        episode: 3,
        title: '<b>Capítulo &amp; 3</b>',
        description: '<p>Resumen <i>breve</i></p>',
        duration: 'PT48M',
        estreno: 1,
      },
      servers: [
        { name: 'Embed69', url: 'https://embed69.org/f/x/', orden: 1 },
        { name: 'Embed69', url: 'https://embed69.org/f/x/', orden: 2 },
        { name: 'Bad', url: 'javascript:alert(1)', orden: 3 },
      ],
    },
  }, 'https://pelisplushd.bz/serie/demo');
  assert.equal(ep.title, 'Capítulo & 3');
  assert.equal(ep.description, 'Resumen breve');
  assert.equal(ep.duration, 48);
  assert.equal(ep.premiere, true);
  assert.equal(ep.servers.length, 1);
});

