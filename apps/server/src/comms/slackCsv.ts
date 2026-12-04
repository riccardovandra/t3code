/**
 * slack-mcp-server answers with RFC 4180 CSV: a header row, quoted fields that
 * may hold commas, doubled quotes and newlines, and a `Cursor` column whose
 * value on the last row is the next page's cursor.
 *
 * @module comms/slackCsv
 */

export type CsvRecord = Readonly<Record<string, string>>;

export const parseCsvRows = (text: string): Array<Array<string>> => {
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        field += char;
      }
      i += 1;
      continue;
    }
    if (char === '"' && field === "") {
      quoted = true;
    } else if (char === ",") {
      endField();
    } else if (char === "\r" && text[i + 1] === "\n") {
      endRow();
      i += 1;
    } else if (char === "\n") {
      endRow();
    } else {
      field += char;
    }
    i += 1;
  }
  if (field !== "" || row.length > 0) endRow();
  return rows;
};

/** Rows keyed by the header. Blank lines are dropped. */
export const parseCsv = (text: string): Array<CsvRecord> => {
  const [header, ...rows] = parseCsvRows(text.trim());
  if (!header) return [];
  return rows
    .filter((row) => row.some((value) => value !== ""))
    .map((row) => Object.fromEntries(header.map((name, index) => [name, row[index] ?? ""])));
};

/** The next page's cursor, which the server puts in the last row's `Cursor` column. */
export const csvCursor = (records: ReadonlyArray<CsvRecord>): string | null => {
  const cursor = records.at(-1)?.["Cursor"]?.trim();
  return cursor ? cursor : null;
};
