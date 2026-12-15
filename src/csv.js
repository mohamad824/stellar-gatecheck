// Dependency-free RFC 4180 CSV reader/writer (Node + browser, like core.js).
//
// Reader (parseCsvRows):
//   - quoted fields may contain the delimiter, CR/LF (multiline fields) and
//     escaped quotes ("" -> "); unquoted fields are preserved verbatim,
//     including leading/trailing spaces (trimming is the caller's choice).
//   - CRLF, LF and lone CR are row terminators; a leading BOM is stripped.
//   - empty cells are preserved ("a,,c" -> ["a", "", "c"], "a," -> ["a", ""]);
//     completely empty lines are skipped, so a trailing newline adds no row.
//   - the delimiter is auto-detected from the header (first non-empty
//     record): ";" wins only when unquoted semicolons outnumber unquoted
//     commas there, otherwise ",". Pass { delimiter } to force one.
//   - malformed input throws (never a silent best-effort misparse of payment
//     data): unterminated quoted field, a quote inside an unquoted field,
//     characters after a closing quote, or a NUL byte. The error message and
//     its `.line` property carry the 1-based physical line number.
//   - ragged rows are returned as-is; column-count policy is the caller's.
//
// Writer (csvEscape / csvRow):
//   - RFC 4180 quoting: quote when the cell contains the delimiter, a quote,
//     CR or LF (or leading/trailing whitespace, so it survives other tools),
//     doubling internal quotes.
//   - spreadsheet formula-injection defence (OWASP): a cell whose first
//     character — or first non-whitespace character — is one of = + - @
//     (tab/CR starts are covered by the whitespace scan) is prefixed with a
//     single quote, so Excel/Sheets render it as text, never as a formula.
//     Trade-off, by design: legit values like phone "+62..." or amount "-5"
//     also gain the apostrophe in the file (spreadsheets hide it on display).

const FORMULA_STARTERS = new Set(["=", "+", "-", "@"]);

function csvError(line, detail) {
  const err = new Error(`CSV parse error at line ${line}: ${detail}`);
  err.name = "CsvParseError";
  err.line = line;
  return err;
}

// Count unquoted "," vs ";" in the first non-empty record (the header),
// honouring quoted sections so e.g. "a;b",c still detects comma.
function detectDelimiter(text) {
  let i = 0;
  // Skip leading empty lines (parseCsvRows skips them too).
  while (i < text.length && (text[i] === "\n" || text[i] === "\r")) i++;
  let commas = 0, semicolons = 0, inQuotes = false, fieldStart = true;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++; // escaped quote, stay inQuotes
        else inQuotes = false;
      }
      continue;
    }
    if (ch === '"' && fieldStart) { inQuotes = true; fieldStart = false; continue; }
    if (ch === "\n" || ch === "\r") break; // end of header record
    if (ch === ",") { commas++; fieldStart = true; continue; }
    if (ch === ";") { semicolons++; fieldStart = true; continue; }
    fieldStart = false;
  }
  return semicolons > commas ? ";" : ",";
}

export function parseCsvRows(text, opts = {}) {
  if (text === null || text === undefined) return [];
  if (typeof text !== "string")
    throw new TypeError(`parseCsvRows: text must be a string, got ${typeof text}`);
  const src = text.replace(/^\uFEFF+/, "");
  if (!src) return [];
  // Resource caps (v0.8.1): oversized input is refused, never parsed
  // into unbounded memory. Callers may raise/lower via opts.
  const maxBytes = opts?.maxBytes ?? 10_000_000;
  const maxRows = opts?.maxRows ?? 100_000;
  if (src.length > maxBytes)
    throw new RangeError(`parseCsvRows: input ${src.length} chars exceeds maxBytes ${maxBytes}`);
  let delimiter = opts && opts.delimiter;
  if (delimiter === undefined || delimiter === null) delimiter = detectDelimiter(src);
  else if (typeof delimiter !== "string" || delimiter.length !== 1 ||
      delimiter === '"' || delimiter === "\r" || delimiter === "\n" || delimiter === "\0")
    throw new TypeError(`parseCsvRows: delimiter must be a single character other than quote/CR/LF/NUL, got ${JSON.stringify(delimiter)}`);

  const rows = [];
  let row = [], parts = [], started = false; // started: current record has any content
  let state = "fieldStart"; // fieldStart | unquoted | quoted | afterQuote
  let line = 1, fieldStartLine = 1;

  const endField = () => { row.push(parts.join("")); parts = []; state = "fieldStart"; };
  const endRecord = () => {
    if (!started) return; // empty line: skip
    endField(); rows.push(row); row = []; started = false;
    if (rows.length > maxRows)
      throw new RangeError(`parseCsvRows: more than maxRows ${maxRows} rows`);
  };
  // Consume a row terminator at src[i] (CRLF counts once); returns next index.
  const consumeTerminator = (i) => (src[i] === "\r" && src[i + 1] === "\n" ? i + 2 : i + 1);

  for (let i = 0; i < src.length;) {
    const ch = src[i];
    if (ch === "\0") throw csvError(line, "NUL byte in input (binary data is not CSV)");
    if (state === "quoted") {
      if (ch === '"') {
        if (src[i + 1] === '"') { parts.push('"'); i += 2; }
        else { state = "afterQuote"; i++; }
      } else if (ch === "\r" || ch === "\n") {
        const next = consumeTerminator(i);
        parts.push(src.slice(i, next)); // preserve the line break verbatim
        line++; i = next;
      } else { parts.push(ch); i++; }
      continue;
    }
    if (ch === "\r" || ch === "\n") { endRecord(); line++; i = consumeTerminator(i); continue; }
    if (ch === delimiter) { started = true; endField(); i++; continue; }
    if (state === "afterQuote")
      throw csvError(line, `unexpected character ${JSON.stringify(ch)} after closing quote ` +
        `(quoted field started at line ${fieldStartLine}); expected delimiter or end of line`);
    if (ch === '"') {
      if (state === "unquoted")
        throw csvError(line, 'unexpected quote inside unquoted field; ' +
          'quote the whole field and escape inner quotes as ""');
      state = "quoted"; started = true; fieldStartLine = line; i++; continue;
    }
    state = "unquoted"; started = true; parts.push(ch); i++;
  }
  if (state === "quoted")
    throw csvError(fieldStartLine, `unterminated quoted field (started at line ${fieldStartLine}, ` +
      `reached end of input at line ${line})`);
  endRecord(); // final record without a trailing newline (no-op if none)
  return rows;
}

export function csvEscape(value, delimiter = ",") {
  if (value === null || value === undefined) return "";
  let s = String(value);
  const firstMeaningful = s.replace(/^\s+/, "")[0];
  if (FORMULA_STARTERS.has(firstMeaningful) || s[0] === "\t" || s[0] === "\r")
    s = "'" + s;
  const needsQuotes = s.includes(delimiter) || s.includes('"') ||
    s.includes("\r") || s.includes("\n") || s !== s.trim();
  return needsQuotes ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(cells, delimiter = ",") {
  if (!Array.isArray(cells))
    throw new TypeError(`csvRow: cells must be an array, got ${typeof cells}`);
  return cells.map((c) => csvEscape(c, delimiter)).join(delimiter);
}
