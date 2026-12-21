const fs = require('fs');
const [file, pattern, flags = 'g', limit = '8'] = process.argv.slice(2);
const h = fs.readFileSync(file, 'utf8');
const re = new RegExp(pattern, flags);
let m, n = 0;
while ((m = re.exec(h)) && n < Number(limit)) {
  console.log(`@${m.index}: ${JSON.stringify(m[0].replace(/\s+/g, ' ').slice(0, 400))}`);
  n++;
}
console.log('shown', n);
