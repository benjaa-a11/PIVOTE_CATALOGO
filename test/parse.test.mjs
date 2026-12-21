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
