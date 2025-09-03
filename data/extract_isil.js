// Node.js script to extract all ISIL codes from territorio.csv
// Usage: node extract_isil.js data/territorio.csv > data/all_isil_codes.txt

const fs = require('fs');
const readline = require('readline');

const territorioPath = process.argv[2];
if (!territorioPath) {
    console.error('Usage: node extract_isil.js <territorio.csv>');
    process.exit(1);
}

const rl = readline.createInterface({
    input: fs.createReadStream(territorioPath),
    crlfDelay: Infinity
});

let header = true;
const isilSet = new Set();

rl.on('line', (line) => {
    if (header) { header = false; return; }
    const match = line.match(/"([A-Z]{2}-[A-Z0-9]+)"/);
    if (match) {
        isilSet.add(match[1]);
    }
});

rl.on('close', () => {
    for (const isil of isilSet) {
        console.log(isil);
    }
    console.error(`Extracted ${isilSet.size} ISIL codes.`);
});
