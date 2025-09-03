
// OPAC SBN Map - Minimal, Readable Backend
// Provides library location data and book/author search using local data and yaz-client (Z39.50)
// No SRU, no OPAC SBN API, only open data and Z39.50 fallback

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const xml2js = require('xml2js');
const csv = require('csv-parser');
const { spawn } = require('child_process');

const app = express();
const port = 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// No OPAC SBN client: all live search is via yaz-client (Z39.50) or local data only

// Data storage
let bibliotecheData = {
  territorio: [],
  contatti: {},
  tipologie: {},
  patrimonio: {},
  fondiSpeciali: {}
};
let lastInitializationError = null; // For diagnostics only

// Load and parse CSV files
function loadCSVData() {
  return new Promise((resolve, reject) => {
    // Load territorio.csv
    const territorioData = [];
  // Prefer filtered SBN-only file if available, fallback to full territorio.csv
  const territorioFile = fs.existsSync(path.join(__dirname, 'data', 'territorio_sbn.csv'))
    ? 'territorio_sbn.csv'
    : 'territorio.csv';
  fs.createReadStream(path.join(__dirname, 'data', territorioFile))
      .pipe(csv({ separator: ';' })) // Use semicolon separator
      .on('data', (row) => {
        // Convert comma decimal separators to dot for parsing
        const lat = parseFloat(row.latitudine?.replace(',', '.'));
        const lng = parseFloat(row.longitudine?.replace(',', '.'));
        
        territorioData.push({
          codiceIsil: row['codice-isil'],
          denominazione: row.denominazione,
          latitudine: isNaN(lat) ? null : lat,
          longitudine: isNaN(lng) ? null : lng,
          indirizzo: row.indirizzo,
          cap: row.cap,
          comune: row.comune,
          provincia: row.provincia,
          regione: row.regione,
          nazione: row.nazione || 'Italia'
        });
      })
      .on('end', () => {
        bibliotecheData.territorio = territorioData;
        console.log(`Loaded ${territorioData.length} libraries from territorio.csv`);
        
  // Load tipologie.csv
  fs.createReadStream(path.join(__dirname, 'data', 'tipologie.csv'))
          .pipe(csv({ separator: ';' })) // Use semicolon separator
          .on('data', (row) => {
            bibliotecheData.tipologie[row['codice-isil']] = {
              tipologiaFunzionale: row['tipologia-funzionale'],
              tipologiaAmministrativa: row['tipologia-amministrativa']
            };
          })
          .on('end', () => {
            console.log('Loaded library types from tipologie.csv');
            resolve();
          });
      })
      .on('error', reject);
  });
}

// Load and parse XML files
function loadXMLData() {
  const parser = new xml2js.Parser();
  
  return Promise.all([
    // Load contatti.xml
    new Promise((resolve, reject) => {
      fs.readFile(path.join(__dirname, 'data', 'contatti.xml'), (err, data) => {
        if (err) return reject(err);
        parser.parseString(data, (err, result) => {
          if (err) return reject(err);
          
          result.biblioteche.biblioteca.forEach(bib => {
            const codiceIsil = bib.$['codice-isil'];
            bibliotecheData.contatti[codiceIsil] = {
              denominazione: bib.$.denominazione,
              codiceSbn: bib.$['codice-sbn'],
              contatti: bib.contatto ? bib.contatto.map(c => ({
                tipo: c.$.tipo,
                valore: c._,
                note: c.$.note
              })) : []
            };
          });
          console.log('Loaded contacts from contatti.xml');
          resolve();
        });
      });
    }),
    
    // Load patrimonio.xml
    new Promise((resolve, reject) => {
      fs.readFile(path.join(__dirname, 'data', 'patrimonio.xml'), (err, data) => {
        if (err) return reject(err);
        parser.parseString(data, (err, result) => {
          if (err) return reject(err);
          
          result.biblioteche.biblioteca.forEach(bib => {
            const codiceIsil = bib.$['codice-isil'];
            bibliotecheData.patrimonio[codiceIsil] = {
              denominazione: bib.$.denominazione,
              materiali: bib.materiale ? bib.materiale.map(m => ({
                categoria: m.$.categoria,
                tipo: m._,
                posseduto: m.$.posseduto ? parseInt(m.$.posseduto) : null
              })) : []
            };
          });
          console.log('Loaded patrimony data from patrimonio.xml');
          resolve();
        });
      });
    }),
    
    // Load fondi-speciali.xml
    new Promise((resolve, reject) => {
      fs.readFile(path.join(__dirname, 'data', 'fondi-speciali.xml'), (err, data) => {
        if (err) return reject(err);
        parser.parseString(data, (err, result) => {
          if (err) return reject(err);
          
          result.biblioteche.biblioteca.forEach(bib => {
            const codiceIsil = bib.$['codice-isil'];
            bibliotecheData.fondiSpeciali[codiceIsil] = {
              denominazione: bib.$.denominazione,
              fondi: bib['fondo-speciale'] ? bib['fondo-speciale'].map(f => ({
                codice: f.codice[0],
                denominazione: f.denominazione[0],
                fondoDepositato: f['fondo-depositato'][0],
                catalogazioneInventario: f['catalogazione-inventario'][0],
                tipologiaFondo: f['tipologia-fondo'][0]
              })) : []
            };
          });
          console.log('Loaded special collections from fondi-speciali.xml');
          resolve();
        });
      });
    })
  ]);
}

// Initialize data loading
async function initializeData() {
  try {
    await loadCSVData();
    await loadXMLData();
    console.log('All data loaded successfully');
  lastInitializationError = null;
  } catch (error) {
    console.error('Error loading data:', error);
  lastInitializationError = error && (error.stack || error.message || String(error));
  }
}


// API: Search books/authors via yaz-client (Z39.50) only
// Example: POST /api/z3950-search { query: 'Dante', searchType: 'author' }
app.post('/api/z3950-search', async (req, res) => {
  const { query, searchType = 'title' } = req.body;
  if (!query) return res.status(400).json({ error: 'Query is required' });
  // Build PQF query for yaz-client
  let pqfQuery;
  if (searchType === 'author') pqfQuery = `@attr 1=1003 "${query}"`;
  else if (searchType === 'title') pqfQuery = `@attr 1=4 "${query}"`;
  else pqfQuery = `@attr 1=1016 "${query}"`;
  const yazPath = 'E:/yazclient/YAZ/bin/yaz-client.exe';
  const yazArgs = [`opac.sbn.it:2100/nopac`, '-c', `find ${pqfQuery}`, '-c', 'show 1+10', '-c', 'quit'];
  const yaz = spawn(yazPath, yazArgs);
  let output = '';
  yaz.stdout.on('data', (data) => { output += data.toString(); });
  yaz.stderr.on('data', (data) => { output += data.toString(); });
  yaz.on('close', (code) => {
    // Parse yaz-client output (very basic, for demo)
    const records = [];
    const lines = output.split('\n');
    let current = {};
    lines.forEach(line => {
      if (/^Title:/i.test(line)) current.title = line.replace(/^Title:/i, '').trim();
      if (/^Author:/i.test(line)) current.author = line.replace(/^Author:/i, '').trim();
      if (/^Publisher:/i.test(line)) current.publisher = line.replace(/^Publisher:/i, '').trim();
      if (/^Year:/i.test(line)) current.year = line.replace(/^Year:/i, '').trim();
      if (/^ISIL:/i.test(line)) current.isil = line.replace(/^ISIL:/i, '').trim();
      if (/^Library:/i.test(line)) current.libraryName = line.replace(/^Library:/i, '').trim();
      if (/^\s*$/.test(line) && Object.keys(current).length > 0) {
        records.push(current);
        current = {};
      }
    });
    // Enrich with library location if possible
    const sbnIsilSet = new Set(bibliotecheData.territorio.map(l => l.codiceIsil));
    const enriched = records.map(rec => {
      let territorio = null;
      let contatti = null;
      if (rec.isil && sbnIsilSet.has(rec.isil)) {
        territorio = bibliotecheData.territorio.find(l => l.codiceIsil === rec.isil) || {};
        contatti = bibliotecheData.contatti[rec.isil] || {};
      } else if (rec.libraryName) {
        territorio = bibliotecheData.territorio.find(l => l.denominazione && l.denominazione.toLowerCase().includes(rec.libraryName.toLowerCase()));
        if (territorio) contatti = bibliotecheData.contatti[territorio.codiceIsil] || {};
      }
      return {
        ...rec,
        library: territorio ? {
          codiceIsil: territorio.codiceIsil,
          denominazione: contatti?.denominazione || territorio.denominazione || '',
          indirizzo: territorio.indirizzo || contatti?.indirizzo || '',
          cap: territorio.cap || contatti?.cap || '',
          comune: territorio.comune || '',
          provincia: territorio.provincia || '',
          regione: territorio.regione || '',
          latitudine: territorio.latitudine,
          longitudine: territorio.longitudine,
          contatti: contatti?.contatti || []
        } : null
      };
    });
    res.json({ query, searchType, records: enriched });
  });
});

// Get all libraries with location data (optimized)
app.get('/api/libraries', (req, res) => {
  const { minimal = 'false' } = req.query;
  
  if (minimal === 'true') {
    // Return minimal data for map display
    const minimalLibraries = bibliotecheData.territorio.map(lib => {
      const contatti = bibliotecheData.contatti[lib.codiceIsil] || {};
      return {
        codiceIsil: lib.codiceIsil,
        denominazione: contatti.denominazione || lib.denominazione,
        latitudine: lib.latitudine,
        longitudine: lib.longitudine,
        comune: lib.comune,
        provincia: lib.provincia,
        regione: lib.regione
      };
    });
    return res.json(minimalLibraries);
  }
  // Return full data for all libraries
  const fullLibraries = bibliotecheData.territorio.map(lib => {
    const contatti = bibliotecheData.contatti[lib.codiceIsil] || {};
    const tipologie = bibliotecheData.tipologie[lib.codiceIsil] || {};
    return {
      ...lib,
      ...contatti,
      ...tipologie
    };
  });
  res.json(fullLibraries);
});

// Search local holdings (patrimonio) to find which libraries likely hold a given title/author
app.post('/api/book-holdings', (req, res) => {
  const { author = '', title = '' } = req.body || {};
  if (!author && !title) {
    return res.status(400).json({ error: 'author or title required' });
  }

  const titleLower = (title || '').toLowerCase();
  const authorLower = (author || '').toLowerCase();

  // Improved matching: tokenize query, require token length >=3 and word-boundary matches
  const q = `${title} ${author}`.trim().toLowerCase();
  const tokens = q.split(/\s+/).filter(t => t && t.length >= 3);

  const scores = [];

  if (tokens.length === 0) {
    return res.json([]);
  }

  Object.keys(bibliotecheData.patrimonio).forEach(isil => {
    const record = bibliotecheData.patrimonio[isil];
    if (!record || !Array.isArray(record.materiali)) return;

    let matchCount = 0;
    let ownedCount = 0;

    record.materiali.forEach(m => {
      try {
        const text = (m.tipo || '').toLowerCase();
        if (!text) return;

        tokens.forEach(tok => {
          // word boundary match to avoid partial matches (e.g., 'art' matching 'cart')
          const re = new RegExp('\\\b' + tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
          if (re.test(text)) {
            matchCount++;
            if (m.posseduto && Number(m.posseduto) > 0) ownedCount++;
          }
        });
      } catch (e) { /* ignore malformed entries */ }
    });

    if (matchCount > 0) {
      const territorio = bibliotecheData.territorio.find(l => l.codiceIsil === isil) || {};
      const contatti = bibliotecheData.contatti[isil] || {};
      const tipologie = bibliotecheData.tipologie[isil] || {};

      // score: prioritize ownedCount and number of tokens matched, then presence of coordinates
      let score = matchCount + (ownedCount * 2);
      if (territorio.latitudine && territorio.longitudine) score += 1;

      scores.push({
        isil,
        denominazione: contatti.denominazione || territorio.denominazione || '',
        latitudine: territorio.latitudine,
        longitudine: territorio.longitudine,
        comune: territorio.comune,
        provincia: territorio.provincia,
        regione: territorio.regione,
        tipologiaFunzionale: tipologie.tipologiaFunzionale || '',
        score,
        matchCount,
        ownedCount
      });
    }
  });

  // Sort by score desc, then ownedCount, then presence of coords
  scores.sort((a, b) => (b.score - a.score) || (b.ownedCount - a.ownedCount) || ((b.latitudine && b.longitudine ? 1 : 0) - (a.latitudine && a.longitudine ? 1 : 0)));

  // Enrich results with contact/address info
  res.json(scores.map(s => {
    const territorio = bibliotecheData.territorio.find(l => l.codiceIsil === s.isil) || {};
    const contatti = bibliotecheData.contatti[s.isil] || {};
    return {
      codiceIsil: s.isil,
      denominazione: contatti.denominazione || s.denominazione || territorio.denominazione || '',
      latitudine: s.latitudine,
      longitudine: s.longitudine,
      indirizzo: territorio.indirizzo || contatti.indirizzo || '',
      cap: territorio.cap || contatti.cap || '',
      comune: s.comune || territorio.comune || '',
      provincia: s.provincia || territorio.provincia || '',
      regione: s.regione || territorio.regione || '',
      tipologiaFunzionale: s.tipologiaFunzionale || (bibliotecheData.tipologie[s.isil] && bibliotecheData.tipologie[s.isil].tipologiaFunzionale) || '',
      contatti: contatti.contatti || [],
      score: s.score,
      matchCount: s.matchCount,
      ownedCount: s.ownedCount
    };
  }));
});

// Combined holdings endpoint: try OPAC, local patrimonio, and heuristics, then merge results
app.post('/api/combined-book-holdings', async (req, res) => {
  const { author = '', title = '', subject = '' } = req.body || {};

  if (!author && !title && !subject) {
    return res.status(400).json({ error: 'author, title or subject required' });
  }

  const normalized = (s) => (s || '').toString().trim();
  const qAuthor = normalized(author).toLowerCase();
  const qTitle = normalized(title).toLowerCase();
  const qSubject = normalized(subject).toLowerCase();

  const combinedResults = new Map(); // key: isil -> { isil, denominazione, latitudine, longitudine, score, sources: [] }

  // 1) Try OPAC SBN (best-effort; opacClient may be a stub)
  try {
    if (opacClient && typeof opacClient.search === 'function') {
      const q = `${title || ''} ${author || ''}`.trim();
      if (q) {
        try {
          const opacResp = await opacClient.search(q, 'title', 30);
          if (opacResp && Array.isArray(opacResp.records)) {
            opacResp.records.forEach(rec => {
              // Some OPAC records may include holding libraries or identifiers; try to extract ISIL or SBN code
              const isil = (rec.isil || rec.codiceIsil || rec.libraryIsil || '').toString();
              const sbn = (rec.codiceSbn || rec.sbn || '').toString();
              // If we can map to a known library by ISIL or SBN, prefer that
              let lib = null;
              if (isil) lib = bibliotecheData.territorio.find(l => l.codiceIsil === isil);
              if (!lib && sbn) lib = bibliotecheData.territorio.find(l => (bibliotecheData.contatti[l.codiceIsil] && bibliotecheData.contatti[l.codiceIsil].codiceSbn) === sbn);
              // If no mapping, skip adding specific library from OPAC record
              if (lib) {
                const key = lib.codiceIsil || lib.codiceIsil;
                const existing = combinedResults.get(key) || { isil: key, denominazione: bibliotecheData.contatti[key] ? bibliotecheData.contatti[key].denominazione : lib.denominazione, latitudine: lib.latitudine, longitudine: lib.longitudine, score: 0, sources: [] };
                existing.score = Math.max(existing.score, 120); // give OPAC explicit holdings very high score
                existing.sources = Array.from(new Set(existing.sources.concat(['opac'])));
                combinedResults.set(key, existing);
              }
            });
          }
        } catch (e) {
          // OPAC may throw or be unavailable; ignore and continue with other strategies
          console.warn('OPAC search failed inside combined endpoint:', e && e.message);
        }
      }
    }
  } catch (e) {
    console.warn('OPAC combined step error:', e && e.message);
  }

  // 2) Local patrimonio matching using tokenized word-boundary scoring (prefer owned items)
  try {
    const queryTokens = `${title} ${author}`.trim().toLowerCase().split(/\s+/).filter(t => t && t.length >= 3);
    if (queryTokens.length > 0) {
      Object.keys(bibliotecheData.patrimonio).forEach(isil => {
        const record = bibliotecheData.patrimonio[isil];
        if (!record || !Array.isArray(record.materiali)) return;

        let matchCount = 0;
        let ownedCount = 0;

        record.materiali.forEach(m => {
          try {
            const text = (m.tipo || '').toLowerCase();
            if (!text) return;
            queryTokens.forEach(tok => {
              const re = new RegExp('\\\b' + tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
              if (re.test(text)) {
                matchCount++;
                if (m.posseduto && Number(m.posseduto) > 0) ownedCount++;
              }
            });
          } catch (e) { }
        });

        if (matchCount > 0) {
          const territorio = bibliotecheData.territorio.find(l => l.codiceIsil === isil) || {};
          const contatti = bibliotecheData.contatti[isil] || {};
          const key = isil;
          const existing = combinedResults.get(key) || { isil: key, denominazione: contatti.denominazione || territorio.denominazione || '', latitudine: territorio.latitudine, longitudine: territorio.longitudine, score: 0, sources: [] };
          const localScore = matchCount + (ownedCount * 2) + (territorio.latitudine && territorio.longitudine ? 1 : 0);
          existing.score = Math.max(existing.score, localScore);
          existing.sources = Array.from(new Set(existing.sources.concat(['local'])));
          combinedResults.set(key, existing);
        }
      });
    }
  } catch (e) {
    console.warn('Local patrimonio combined step error:', e && e.message);
  }

  // 3) Heuristic / fuzzy matching across all libraries (fallback)
  try {
    const bigCities = ['roma','milano','napoli','torino','palermo','genova','bologna','firenze','bari','catania','venezia'];
    bibliotecheData.territorio.forEach(lib => {
      const key = lib.codiceIsil;
      const libName = (lib.denominazione || '').toLowerCase();
      const libComune = (lib.comune || '').toLowerCase();
      const tip = (bibliotecheData.tipologie[key] && bibliotecheData.tipologie[key].tipologiaFunzionale) ? bibliotecheData.tipologie[key].tipologiaFunzionale.toLowerCase() : '';

      let score = 0;
      const reasons = [];

      if (libName.includes('nazionale') || libName.includes('central')) { score += 15; reasons.push('nationale'); }
      if (libName.includes('universit') || tip.includes('universit')) { score += 12; reasons.push('universitaria'); }
      if (libName.includes('statale') || libName.includes('regional')) { score += 10; reasons.push('statale/regionale'); }
      if (libName.includes('comunale') || libName.includes('civica') || libName.includes('pubblica')) { score += 8; reasons.push('pubblica'); }

      if (qSubject) {
        if (qSubject.includes('letteratura') && (libName.includes('lettere') || libName.includes('umanistic'))) { score += 10; reasons.push('subject-literature'); }
        if (qSubject.includes('storia') && (libName.includes('storia') || libName.includes('archivio'))) { score += 10; reasons.push('subject-history'); }
      }

      if (qAuthor) {
        if (qAuthor.includes('dante') && (lib.comune === 'Firenze' || lib.regione === 'Toscana' || libName.includes('dant'))) { score += 8; reasons.push('author-dante'); }
        if (qAuthor.includes('manzoni') && (lib.regione === 'Lombardia' || lib.comune && lib.comune.toLowerCase().includes('milano'))) { score += 8; reasons.push('author-manzoni'); }
      }

      if (qTitle) {
        if (qTitle.includes('divina commedia') && (lib.regione === 'Toscana' || libName.includes('dant'))) { score += 8; reasons.push('title-dantesca'); }
        if (qTitle.includes('promessi sposi') && (lib.regione === 'Lombardia' || libName.includes('manzoni'))) { score += 8; reasons.push('title-manzoni'); }
      }

      if (libComune && bigCities.some(c => libComune.includes(c))) { score += 5; reasons.push('big-city'); }

      if (score >= 5) {
        const existing = combinedResults.get(key) || { isil: key, denominazione: (bibliotecheData.contatti[key] && bibliotecheData.contatti[key].denominazione) || lib.denominazione || '', latitudine: lib.latitudine, longitudine: lib.longitudine, score: 0, sources: [] };
        existing.score = Math.max(existing.score, score);
        existing.sources = Array.from(new Set(existing.sources.concat(['heuristic'])));
        combinedResults.set(key, existing);
      }
    });
  } catch (e) {
    console.warn('Heuristic combined step error:', e && e.message);
  }

  // Convert map to sorted array
  const merged = Array.from(combinedResults.values()).map(item => ({ ...item, score: item.score || 0 }));
  merged.sort((a, b) => b.score - a.score);

  // Enrich merged results with contact/address info (use codiceIsil key)
  let hasOpacMatches = false;
  let hasLocalMatches = false;
  let hasHeuristicMatches = false;
  const enriched = merged.map(item => {
    const key = item.isil || item.codiceIsil || '';
    const territorio = bibliotecheData.territorio.find(l => l.codiceIsil === key) || {};
    const contatti = bibliotecheData.contatti[key] || {};
    // detect sources
    const sources = item.sources || [];
    if (sources.includes('opac')) hasOpacMatches = true;
    if (sources.includes('local')) hasLocalMatches = true;
    if (sources.includes('heuristic')) hasHeuristicMatches = true;

    return {
      codiceIsil: key,
      denominazione: contatti.denominazione || item.denominazione || territorio.denominazione || '',
      latitudine: item.latitudine || territorio.latitudine,
      longitudine: item.longitudine || territorio.longitudine,
      indirizzo: territorio.indirizzo || contatti.indirizzo || '',
      cap: territorio.cap || contatti.cap || '',
      comune: item.comune || territorio.comune || '',
      provincia: item.provincia || territorio.provincia || '',
      regione: item.regione || territorio.regione || '',
      tipologiaFunzionale: item.tipologiaFunzionale || (bibliotecheData.tipologie[key] && bibliotecheData.tipologie[key].tipologiaFunzionale) || '',
      contatti: contatti.contatti || [],
      score: item.score || 0,
      sources: item.sources || item.sources || []
    };
  });
  res.json({ count: enriched.length, libraries: enriched, hasOpacMatches, hasLocalMatches, hasHeuristicMatches });
});

// Helper function to extract year from publisher field
function extractYear(publisherField) {
  if (!publisherField) return '';
  const yearMatch = publisherField.match(/(\d{4})/);
  return yearMatch ? yearMatch[1] : '';
}

// Search libraries by various criteria
app.get('/api/search/libraries', (req, res) => {
  const { q, tipo, regione, provincia } = req.query;
  
  let filteredLibraries = bibliotecheData.territorio;
  
  // Filter by search query (name or city)
  if (q) {
    const searchTerm = q.toLowerCase();
    filteredLibraries = filteredLibraries.filter(lib => 
      lib.denominazione.toLowerCase().includes(searchTerm) ||
      lib.comune.toLowerCase().includes(searchTerm)
    );
  }
  
  // Filter by region
  if (regione) {
    filteredLibraries = filteredLibraries.filter(lib => 
      lib.regione.toLowerCase() === regione.toLowerCase()
    );
  }
  
  // Filter by province
  if (provincia) {
    filteredLibraries = filteredLibraries.filter(lib => 
      lib.provincia.toLowerCase() === provincia.toLowerCase()
    );
  }
  
  // Filter by library type
  if (tipo) {
    filteredLibraries = filteredLibraries.filter(lib => {
      const tipologia = bibliotecheData.tipologie[lib.codiceIsil];
      return tipologia && tipologia.tipologiaFunzionale.toLowerCase().includes(tipo.toLowerCase());
    });
  }
  
  // Add additional data to each library
  const enrichedLibraries = filteredLibraries.map(lib => {
    const contatti = bibliotecheData.contatti[lib.codiceIsil] || {};
    const tipologie = bibliotecheData.tipologie[lib.codiceIsil] || {};
    
    return {
      ...lib,
      ...contatti,
      ...tipologie
    };
  });
  
  res.json(enrichedLibraries);
});

// Serve the main HTML page
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Internal status endpoint for health checks and debugging
app.get('/internal/status', (req, res) => {
  try {
    const territorioCount = Array.isArray(bibliotecheData.territorio) ? bibliotecheData.territorio.length : 0;
    const patrimonioCount = bibliotecheData.patrimonio ? Object.keys(bibliotecheData.patrimonio).length : 0;
    const tipologieCount = bibliotecheData.tipologie ? Object.keys(bibliotecheData.tipologie).length : 0;

    res.json({
      ok: true,
      port,
      territorioCount,
      patrimonioCount,
      tipologieCount,
      lastInitializationError
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err && err.stack ? err.stack : String(err) });
  }
});

// Internal endpoint: return a small sample of patrimonio records for inspection
app.get('/internal/sample-patrimonio', (req, res) => {
  try {
    const limit = parseInt(req.query.limit || '10', 10);
    const entries = Object.keys(bibliotecheData.patrimonio).slice(0, limit).map(isil => {
      const rec = bibliotecheData.patrimonio[isil];
      return {
        isil,
        denominazione: rec && rec.denominazione,
        materialiCount: rec && Array.isArray(rec.materiali) ? rec.materiali.length : 0,
        materialiSample: (rec && Array.isArray(rec.materiali) ? rec.materiali.slice(0,3) : [])
      };
    });
    res.json({ count: entries.length, entries });
  } catch (err) {
    res.status(500).json({ error: err && err.stack ? err.stack : String(err) });
  }
});

// Start server
// Start server with protected initialization
app.listen(port, () => {
  console.log(`OPAC SBN Map server running at http://localhost:${port}`);
  // Run initialization asynchronously and surface errors clearly
  initializeData().then(() => {
    console.log('Initialization finished without errors');
    console.log(`Server ready at http://localhost:${port}`);
  }).catch(err => {
    console.error('Initialization failed:', err && err.stack ? err.stack : err);
    // Keep server running but inform about missing data
  });
});

// Capture unhandled rejections to aid debugging
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err && err.stack ? err.stack : err);
});
