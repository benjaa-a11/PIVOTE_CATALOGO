const fs = require('fs');
for (const f of fs.readdirSync('research').filter(x => x.endsWith('.html'))) {
  const h = fs.readFileSync('research/' + f, 'utf8');
  const pages = [...h.matchAll(/[?&]page=(\d+)/g)].map(m => +m[1]);
  console.log(f, '| bytes', h.length, '| maxPage', pages.length ? Math.max(...pages) : '-', '| posters', (h.match(/class="Posters-link/g) || []).length, '| viewsId', (h.match(/data-views-item="(\d+)"/g) || []).slice(0,2).join(',') || '-');
}
