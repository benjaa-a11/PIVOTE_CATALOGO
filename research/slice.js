const fs = require('fs');
const file = process.argv[2];
const start = Number(process.argv[3]);
const end = Number(process.argv[4]);
const html = fs.readFileSync(file, 'utf8');
console.log(html.slice(start, end).replace(/>\s+</g, '>\n<'));
