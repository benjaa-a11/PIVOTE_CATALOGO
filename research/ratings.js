const fs = require('fs');
const h = fs.readFileSync('research/peliculas_list.html', 'utf8');
const re = /<div class="rating[^"]*">([\s\S]{0,200}?)<\/div>/g;
let m, n = 0;
while ((m = re.exec(h)) && n < 8) {
  console.log(`@${m.index}: ${JSON.stringify(m[0].replace(/\s+/g, ' '))}`);
  n++;
}
console.log('total', [...h.matchAll(/<div class="rating/g)].length, 'shown', n);
