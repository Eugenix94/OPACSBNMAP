
# OPAC SBN Map (Minimal Backend)

This is a minimal, readable Node.js + Express backend for visualizing Italian libraries and searching for books/authors using local open data and Z39.50 (yaz-client) only.

## Quick Start

1. Install dependencies:
  ```powershell
  npm install
  ```
2. Start the server:
  ```powershell
  node server.js
  ```
3. Open your browser at [http://localhost:3000](http://localhost:3000)

## API Endpoints

- `GET /api/libraries?minimal=true` — minimal library list for the map
- `POST /api/z3950-search` — search books/authors via Z39.50 (body: `{ query, searchType }`)

## Notes

- No OPAC SBN API or SRU integration (not available as of 2025)
- All live search is via yaz-client (Z39.50) or local data only
- Data files: `territorio.csv`, `contatti.xml`, `patrimonio.xml`, `fondi-speciali.xml`, `tipologie.csv`

## Contributing

This codebase is intentionally simple for open source sharing and further development. Contributions and suggestions are welcome!

- Implement OPAC/SRU or Z39.50 integration to fetch authoritative holdings and populate `opac-sbn-client-new.js`.
- Add an importer to load a per-title holdings CSV or MARCXML and build an inverted index for fast, precise title->library lookups.
- Improve UI (already done): result items and popups show "score" and source badges (opac/local/heuristic) so users see why a library was suggested.

If you want, I can implement OPAC integration or create a small importer for a per-title CSV/MARCXML you provide.

# OPAC SBN Z39.50 Integration

To enable authoritative book/author search and show real library holdings on the map, follow these steps:

## 1. Install YAZ Toolkit (Windows)
- Download YAZ: https://www.indexdata.com/resources/software/yaz/
- Run the installer and add the install directory (e.g., `C:\Program Files\YAZ\bin`) to your PATH.

## 2. Test Z39.50 Connectivity
- Open PowerShell and run:
  yaz-client opac.sbn.it:2100/nopac
- At the prompt, type:
  find @attr 1=4 "dante"
  show 1+5
  quit
- You should see bibliographic records. If not, check your PATH and network settings.

## 3. Backend Integration
- The backend uses `searchWithYaz` in `z3950-client.js` to call `yaz-client`.
- When YAZ is installed, the backend will fetch real records.
- Improve the MARC parsing logic in `parseYazOutput` to extract ISIL codes and match libraries for accurate results.

## 4. Remove Demo Results
- Once real integration is confirmed, remove the mock/demo fallback in `/api/z3950-search` in `server.js`.

## 5. Troubleshooting
- If `yaz-client` is not recognized, verify PATH and restart PowerShell.
- If results are empty, check network/firewall settings.

## 6. Further Improvements
- For per-title holdings, request a MARCXML or CSV export from ICCU and build an inverted index for fast lookups.
- UI already shows source badges and scores for transparency.

---

For more help, see the official YAZ docs: https://software.indexdata.com/yaz/doc/
