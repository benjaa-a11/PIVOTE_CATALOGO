/** Verificación rápida de los parsers contra fixtures reales del sitio. */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { parseListPage, parseDetail, parseEpisodePayload } from '../src/core/parse.ts';
import { shortHash } from '../src/core/html.ts';

const read = (name) => fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

const movieList = parseListPage(read('peliculas_list.html'), 'https://pelisplushd.bz/peliculas?page=1');
assert.equal(movieList.maxPage, 675, 'paginación de películas');
assert.equal(movieList.items.length, 24, 'items por página');
assert.equal(movieList.items[0].type, 'movie');
assert.equal(movieList.items[0].title, '12 Citas de Navidad');
assert.equal(movieList.items[0].year, 2026);
assert.equal(movieList.items[1].ratingValue, 7, 'rating del listado');
console.log('listado movies OK', { maxPage: movieList.maxPage, sample: movieList.items[0] });

const seriesList = parseListPage(read('series_list.html'), 'https://pelisplushd.bz/series?page=1');
assert.equal(seriesList.maxPage, 155, 'paginación de series');
assert.equal(seriesList.items[0].type, 'series');
console.log('listado series OK', { maxPage: seriesList.maxPage, sample: seriesList.items[0] });

const detail = parseDetail(
  read('movie_xibalba.html'),
  'https://pelisplushd.bz/pelicula/xibalba-mR0Mnn',
);
assert.equal(detail.id, 22901, 'id interno');
assert.equal(detail.title, 'Xibalba');
assert.equal(detail.year, 2017);
assert.equal(detail.duration, null, 'la fuente no publica duración de películas');
assert.equal(detail.rating.value, 4, 'rating IMDB');
assert.equal(detail.originalTitle, 'Curse of the Mayans', 'título original');
assert.ok(detail.synopsis?.length > 200, 'sinopsis completa');
assert.equal(detail.genres.length, 2, 'géneros');
assert.equal(detail.cast.length, 8, 'reparto');
assert.equal(detail.directors.length, 1, 'director');
assert.equal(detail.productionCompanies.length, 1, 'productora');
assert.ok(detail.trailer.embedUrl, 'trailer');
assert.equal(detail.servers.length, 1, 'servidor de película');
console.log('ficha movie OK', {
  id: detail.id, title: detail.title, genres: detail.genres.map((g) => g.name),
  cast: detail.cast.length, servers: detail.servers,
});

const series = parseDetail(
  read('series_dexter.html'),
  'https://pelisplushd.bz/serie/dexter-resurreccion',
);
assert.equal(series.type, 'series');
assert.equal(series.seasons.length, 2, 'temporadas');
assert.equal(series.episodesCount, 18, 'episodiosJSON-LD');
assert.equal(series.seasons[0].episodes.length, 10, 'episodios temporada 1');
assert.equal(series.seasons[0].episodes[0].title, 'Un corazón que late', 'título de episodio');
assert.ok(series.seasons[0].episodes[0].url.endsWith('#s1-e1'));
console.log('ficha series OK', {
  seasons: series.seasons.length, episodes: series.episodesCount,
  first: series.seasons[0].episodes[0],
});

const episode = parseEpisodePayload(
  JSON.parse(read('episode.json')),
  'https://pelisplushd.bz/serie/mas-alla-de-la-sociedad-szWpKH',
);
assert.equal(episode.season, 1);
assert.equal(episode.number, 1);
assert.equal(episode.title, 'Episodio 1');
assert.equal(episode.servers.length, 1);
assert.equal(episode.servers[0].name, 'Embed69');
assert.equal(episode.hash, '#s1-e1');
console.log('episodio OK', episode);
console.log('hash', shortHash('https://pelisplushd.bz/pelicula/xibalba-mR0Mnn'));
console.log('\nTODAS LAS PRUEBAS DE HUMO PASARON');
