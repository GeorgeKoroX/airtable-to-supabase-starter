// Turns one Airtable field value into the value for a typed Postgres column.
// Airtable leaves empty fields out of the API response, so "undefined" is
// the normal way to see a blank cell.

export function convert(value, spec, where = '') {
  const blank = value === undefined || value === null || value === '';

  switch (spec.type) {
    case 'boolean':
      // An unticked checkbox is simply missing from the response.
      return value === true;

    case 'tags':
      if (blank) return [];
      if (!Array.isArray(value)) throw new Error(`${where}: expected a list of options, got ${JSON.stringify(value)}`);
      return value.map(String);

    case 'text':
      return blank ? (spec.default ?? null) : String(value).trim();

    case 'number': {
      if (blank) return spec.default ?? null;
      const n = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(n)) throw new Error(`${where}: "${value}" is not a number`);
      return n;
    }

    case 'date': {
      if (blank) return spec.default ?? null;
      const text = String(value);
      // Date fields arrive as YYYY-MM-DD, date-time fields as a full ISO string.
      if (!/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(text) || Number.isNaN(Date.parse(text))) {
        throw new Error(`${where}: "${value}" is not a date`);
      }
      return text;
    }

    case 'enum': {
      if (blank) return spec.default ?? null;
      if (!Object.hasOwn(spec.values, value)) {
        // A new single-select option was added in Airtable. Fail loudly rather
        // than guess: add it to the enum and to mapping.js, then run again.
        throw new Error(`${where}: option "${value}" has no mapping (known: ${Object.keys(spec.values).join(', ')})`);
      }
      return spec.values[value];
    }

    default:
      throw new Error(`${where}: unknown column type "${spec.type}"`);
  }
}

// Linked-record fields are always a list of record IDs, even for one link.
export function linkedIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`expected a list of record IDs, got ${JSON.stringify(value)}`);
  return value;
}

// Table and column names come from mapping.js and are placed directly into
// SQL, so only plain lower-case identifiers are allowed.
export function ident(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`"${name}" is not a safe SQL identifier`);
  return `"${name}"`;
}
