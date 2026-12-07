/**
 * Display formats. A value is rounded only for display; the binding keeps the
 * value itself. A format is a name with optional decimals: `usd_m`, `m:2`, `pct:0`.
 *
 * | Format | Shows | From |
 * |---|---|---|
 * | `usd_m` | $12.3M, ($1.6M) | dollars |
 * | `m` | 12.3, (1.6) | dollars, in millions |
 * | `k` | 4,175 | dollars, in thousands |
 * | `usd` | $1,234,567 | dollars |
 * | `num` | 1,234.5 | a number |
 * | `int` | 1,235 | a number |
 * | `pct` | 21.4% | a number already in percent |
 * | `ratio_pct` | 21.4% | a ratio (0.214) |
 * | `x` | 4.80x | a multiple |
 * | `bps` | 575 bps | basis points |
 * | `spread` | S + 5.75% | basis points over the base rate |
 * | `date` | 30 Sep 2026 | a date |
 * | `month` | Sep 2026 | a date |
 * | `quarter` | Q3 2026 | a date |
 * | `words` | Services business | a CODE_LIKE_THIS |
 * | `text` | as stored | anything |
 */

export const NOT_AVAILABLE = 'n/a';

export const FORMATS = ['usd_m', 'm', 'k', 'usd', 'num', 'int', 'pct', 'ratio_pct', 'x', 'bps', 'spread', 'date', 'month', 'quarter', 'words', 'text'] as const;
export type FormatName = (typeof FORMATS)[number];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

const grouped = (n: number, d: number) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (n: number, body: (abs: number) => string) => (n < 0 ? `(${body(-n)})` : body(n));

function dateParts(v: unknown): [number, number, number] | null {
  if (v === null || v === undefined || v === '') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function parseFormat(spec: string | undefined): { name: FormatName; decimals: number | null } {
  if (!spec) return { name: 'text', decimals: null };
  const [name, d] = spec.split(':');
  if (!(FORMATS as readonly string[]).includes(name)) throw new Error(`Unknown format "${name}". Use one of: ${FORMATS.join(', ')}`);
  return { name: name as FormatName, decimals: d === undefined ? null : Number(d) };
}

/**
 * `labels` holds the names of values on a reference list (BoundData.listLabels): the
 * words format shows a listed value by its list name, and anything else as words.
 */
export function formatValue(value: unknown, spec?: string, blank = NOT_AVAILABLE, labels?: Readonly<Record<string, string>>): string {
  if (value === null || value === undefined || value === '') return blank;
  const { name, decimals } = parseFormat(spec);
  const n = toNumber(value);
  const d = (fallback: number) => decimals ?? fallback;
  switch (name) {
    case 'text':
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    case 'words': {
      const listed = labels?.[String(value)];
      if (listed) return listed;
      const s = String(value).replace(/_/g, ' ').toLowerCase();
      return s.charAt(0).toUpperCase() + s.slice(1);
    }
    case 'date':
    case 'month':
    case 'quarter': {
      const p = dateParts(value);
      if (!p) return String(value);
      const [y, mo, day] = p;
      if (name === 'date') return `${day} ${MONTHS[mo - 1]} ${y}`;
      if (name === 'month') return `${MONTHS[mo - 1]} ${y}`;
      return `Q${Math.ceil(mo / 3)} ${y}`;
    }
  }
  if (n === null) return String(value);
  switch (name) {
    case 'usd_m':
      return n < 0 ? `($${grouped(-n / 1e6, d(1))}M)` : `$${grouped(n / 1e6, d(1))}M`;
    case 'm':
      return signed(n, (a) => grouped(a / 1e6, d(1)));
    case 'k':
      return signed(n, (a) => grouped(a / 1e3, d(0)));
    case 'usd':
      return n < 0 ? `($${grouped(-n, d(0))})` : `$${grouped(n, d(0))}`;
    case 'num':
      return grouped(n, d(1));
    case 'int':
      return grouped(n, 0);
    case 'pct':
      return `${grouped(n, d(1))}%`;
    case 'ratio_pct':
      return `${grouped(n * 100, d(1))}%`;
    case 'x':
      return `${grouped(n, d(2))}x`;
    case 'bps':
      return `${grouped(n, d(0))} bps`;
    case 'spread':
      return `S + ${grouped(n / 100, d(2))}%`;
  }
  return String(value);
}
