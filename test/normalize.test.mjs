import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, buildIndex, makeTitle } from '../src/core/normalize.ts';

const listing = {
  slug: 'xibalba-mR0Mnn', type: 'movie',
  url: 'https://pelisplushd.bz/pelicula/xibalba-mR0Mnn',
  title: 'Xibalba', year: 2017, poster: 'https://image.tmdb.org/t/p/w154/x.jpg',
  ratingValue: 4, ratingRaw: '4/10', order: 1,
};
const detail = {
  id: 22901, slug: listing.slug, url: listing.url, type: 'movie',
  title: 'Xibalba', originalTitle: 'Curse of the Mayans', year: 2017,
  releaseDate: '2017-01-02', duration: null, synopsis: 'Sinopsis de prueba',
  images: { poster: null, hero: null, thumbnail: null },
  rating: { value: null, raw: null, scale: 10, source: 'imdb' },
  views: 397, genres: [{ name: 'Terror', slug: 'terror', id: null, url: null }],
  countries: [], directors: [], writers: [], cast: [], productionCompanies: [],
  language: 'es', trailer: { youtubeId: null, embedUrl: null },
  servers: [{ name: 'Embed69', url: 'https://embed69.org/f/tt2783862/', order: 1 }],
  seasons: [], seasonsCount: 0, episodesCount: 0,
};

test('rellena rating desde el listado cuando la ficha no lo publica', () => {
  const title = makeTitle({ listing, detail }, '2026-01-01T00:00:00.000Z');
  assert.equal(title.rating.value, 4);
  assert.equal(title.id, 22901);
  assert.equal(title.images.poster, listing.poster);
});

test('el catálogo se ordena, deduplica y computa cobertura', () => {
  const entry = { listing, detail };
  const catalog = buildCatalog([entry, entry], {
    mode: 'lite', startedAt: '2026-01-01T00:00:00.000Z', errors: 1,
  });
  assert.equal(catalog.meta.counts.total, 1);
  assert.equal(catalog.meta.errors, 1);
  assert.equal(catalog.meta.coverage.withSynopsis, 1);
  assert.equal(catalog.meta.coverage.withRating, 1);
  assert.equal(buildIndex(catalog).items.length, 1);
});
