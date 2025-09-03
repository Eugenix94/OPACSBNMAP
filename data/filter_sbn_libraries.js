
// Node.js script to filter territorio.csv by a reference SBN ISIL code list
// Usage: node filter_sbn_libraries.js data/territorio.csv data/sbn_isil_list.txt data/territorio_sbn.csv

const fs = require('fs');
const readline = require('readline');

const territorioPath = process.argv[2];
const sbnIsilPath = process.argv[3];
const outputPath = process.argv[4];

if (!territorioPath || !sbnIsilPath || !outputPath) {
    console.error('Usage: node filter_sbn_libraries.js <territorio.csv> <sbn_isil_list.txt> <output.csv>');
    process.exit(1);
}

const sbnIsilSet = new Set(fs.readFileSync(sbnIsilPath, 'utf8').split(/\r?\n/).map(x => x.trim()).filter(Boolean));
console.log(`Loaded ${sbnIsilSet.size} SBN ISIL codes.`);

const rl = readline.createInterface({
    input: fs.createReadStream(territorioPath),
    crlfDelay: Infinity
});

const outputStream = fs.createWriteStream(outputPath);
let headerWritten = false;
let count = 0;

rl.on('line', (line) => {
    if (!headerWritten) {
        outputStream.write(line + '\n');
        headerWritten = true;
        return;
    }
    const match = line.match(/"([A-Z]{2}-[A-Z0-9]+)"/);
    if (match && sbnIsilSet.has(match[1])) {
        outputStream.write(line + '\n');
        count++;
    }
});

rl.on('close', () => {
    outputStream.end();
    console.log(`Filtered ${count} SBN libraries to ${outputPath}`);
});
