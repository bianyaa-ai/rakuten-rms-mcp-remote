/**
 * Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF/LF/CR,
 * UTF-8 BOM). Pure function: no I/O, no network.
 */
export function parseCsv(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    // Skip fully blank lines.
    if (!(row.length === 1 && row[0].trim() === "")) rows.push(row);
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
    } else if (c === "\n") {
      pushRow();
      i++;
    } else {
      field += c;
      i++;
    }
  }
  if (inQuotes) throw new Error("CSVの引用符が閉じていません");
  if (field !== "" || row.length > 0) pushRow();
  return rows;
}

/** Parse "1,234", "¥1,234", "12.5%", "-" (treated as empty). Returns null when not numeric. */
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
