const fs = require('fs');
const file = process.argv[2];
const needles = process.argv.slice(3);
const html = fs.readFileSync(file, 'utf8');
for (const needle of needles) {
  console.log(`\n===== ${needle} =====`);
  const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  let m, count = 0;
  while ((m = re.exec(html)) && count < 12) {
    const start = Math.max(0, m.index - 220);
    const end = Math.min(html.length, m.index + 320);
    console.log(`--- @${m.index} ---`);
    console.log(html.slice(start, end).replace(/\s+/g, ' '));
    count++;
  }
  console.log(`(matches shown: ${count})`);
}
