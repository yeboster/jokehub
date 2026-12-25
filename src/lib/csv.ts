export interface CSVRow {
  values: string[];
  /** 1-based line of the file on which the row starts, blank lines included. */
  lineNumber: number;
}

/**
 * Minimal CSV parser for the joke importer.
 *
 * Follows the quoting rules of RFC 4180: commas and line breaks inside double
 * quotes, `""` as an escaped quote, empty fields. Line endings become `\n`, and
 * blank lines are left out. Values keep their spaces; trimming is the caller's
 * job.
 *
 * Damaged files are read, not rejected. A quote opens a field only at its
 * start, so `6" nail` is plain text. A quoted field runs over a line break only
 * when its closing quote ends the field; otherwise the quote is a stray one and
 * the row ends with its line, instead of swallowing the rows below.
 */
export function parseCSV(input: string): CSVRow[] {
  const text = input.replace(/\r\n?/g, '\n');
  const rows: CSVRow[] = [];
  let values: string[] = [];
  let value = '';
  let quoted = false; // This field opened with a quote.
  let inQuotes = false;
  let lineNumber = 1;
  let rowLine = 1;
  let closingQuote = -1; // Of the current field, once known to end it.

  const endField = () => {
    values.push(value);
    value = '';
    quoted = false;
    inQuotes = false;
  };
  const endRow = () => {
    endField();
    if (values.length > 1 || values[0].trim() !== '') rows.push({ values, lineNumber: rowLine });
    values = [];
    rowLine = lineNumber;
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\n') {
      lineNumber++;
      if (inQuotes && i > closingQuote) closingQuote = findClosingQuote(text, i);
      if (inQuotes && i < closingQuote) value += char;
      else endRow();
    } else if (char === '"' && inQuotes && text[i + 1] === '"') {
      value += '"';
      i++; // Skip the second quote of the pair.
    } else if (char === '"' && (quoted || value.trim() === '')) {
      if (!quoted) value = '';
      quoted = true;
      inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      endField();
    } else {
      value += char;
    }
  }
  endRow();

  return rows;
}

/** The next closing quote after `from` if a comma, a line break or the end follows it, else -1. */
function findClosingQuote(text: string, from: number): number {
  let quote = text.indexOf('"', from);
  while (quote !== -1 && text[quote + 1] === '"') quote = text.indexOf('"', quote + 2);
  if (quote === -1) return -1;
  let next = quote + 1;
  while (text[next] === ' ' || text[next] === '\t') next++;
  return next >= text.length || text[next] === ',' || text[next] === '\n' ? quote : -1;
}
