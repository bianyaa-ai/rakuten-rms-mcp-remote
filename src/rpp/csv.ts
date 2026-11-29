/**
 * Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF/LF/CR,
 * UTF-8 BOM). Pure function: no I/O, no network.
 *
 * Fully blank lines are dropped. `lines[i]` is the 1-based physical line on
 * which `rows[i]` starts, so messages can cite real file line numbers even
 * when blank lines were skipped.
 */
export function parseCsvWithLines(text: string): { rows: string[][]; lines: number[] } {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  const lines: number[] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  let line = 1;
  let rowStartLine = 1;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    // Skip fully blank lines.
    if (!(row.length === 1 && row[0].trim() === "")) {
      rows.push(row);
      lines.push(rowStartLine);
    }
    row = [];
  };
  while (i < src.length) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      if (c === "\n" || (c === "\r" && src[i + 1] !== "\n")) line++;
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === "") {
      inQuotes = true;
      i++;
    } else if (c === ",") {
      pushField();
      i++;
    } else if (c === "\r") {
      pushRow();
      i += src[i + 1] === "\n" ? 2 : 1;
      line++;
      rowStartLine = line;
    } else if (c === "\n") {
      pushRow();
      i++;
      line++;
      rowStartLine = line;
    } else {
      field += c;
      i++;
    }
  }
  if (inQuotes) throw new Error("CSVの引用符が閉じていません");
  if (field !== "" || row.length > 0) pushRow();
  return { rows, lines };
}

export function parseCsv(text: string): string[][] {
  return parseCsvWithLines(text).rows;
}

/**
 * Parse "1,234", "¥1,234", "12.5%", full-width digits. Returns null for blank,
 * "-" and anything non-numeric: a blank cell is "not provided", never 0.
 */
export function parseNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const s = raw
    .normalize("NFKC")
    .replace(/[¥￥,\s]/g, "")
    .replace(/%$/, "");
  if (s === "" || s === "-") return null;
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}
