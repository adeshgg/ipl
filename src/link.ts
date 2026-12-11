/**
 * The query object as an address people can read — `?batter=virat-kohli&bowler=jasprit-bumrah` —
 * and the lists of names that address is read against. Decision 7: the query lives in the URL;
 * this is the one place that knows how it is written. `pnpm corpus` round-trips every labelled
 * question and every value in the vocabulary through it.
 *
 * Grammar: `key=value` pairs, a default being simply absent; every token is lower-case
 * [a-z0-9-] so nothing needs escaping and a list is plain commas.
 *   <filter>=a,b   a filter, named like its field with hyphens (`batter-hand`); `vs` is `opponent`.
 *                  Players, venues and nationalities are a slug of the name the chip shows
 *                  (`virat-kohli`; two people with one slug get `-<id>` added); teams are
 *                  their usual code (`csk`), a defunct side its slug (`deccan-chargers`);
 *                  yes/no for a boolean; a run of numbers is a range (`season=2023-2026,2019`,
 *                  `over=16-20`, `position=1-2`)
 *   by=batter,season   one row per group, and per season as well; `by=season` alone is by season
 *   stat=strike-rate   what the rows are ranked or sorted by
 *   dir=asc            only when it is not the stat's natural direction
 *   min-balls-bowled=500   the qualifier: at least 500 of that stat
 *   top=10             a limit
 * Filters keep their order, so the chips come back in the order they were left. Anything a link
 * says that the vocabulary does not have declines with a reason; nothing is ever dropped quietly.
 */
import {
  FILTER_FIELDS, FILTER_UI, GROUP_BY, METRICS,
  type FilterField, type FilterUi, type GroupBy, type MetricId, type Query,
} from "./query";

export type Scalar = string | number | boolean;
/** `search` is what the user types; `label` is what the chip shows once they have picked. */
export interface Option { value: Scalar; label: string; search?: string }
export type Options = Partial<Record<FilterField, Option[]>>;

/**
 * The five filters whose options are the data itself — 964 people, 15 franchises, 19 seasons,
 * the nationalities. Reading them out of the Parquet means no gazetteer file can fall out of step
 * with what the ETL actually wrote.
 */
export const OPTION_SQL = `
  WITH people AS (
    -- The title's disambiguator, "(Canada cricketer)", is not a name; the scorecard name beside it
    -- already tells two people apart.
    SELECT person_id, any_value(name) AS short,
           regexp_replace(any_value(full_name), ' \\(.*\\)$', '') AS wiki,
           count(*) FILTER (runs IS NOT NULL) AS batted,
           count(*) FILTER (balls_bowled IS NOT NULL) AS bowled
    FROM innings_player GROUP BY 1),
  named AS (
    -- Searching has to match both, because Cricsheet writes "V Suryavanshi" and Wikipedia
    -- writes "Vaibhav Sooryavanshi", and a person may type either half of either one.
    SELECT person_id, batted, bowled, coalesce(wiki, short) AS label,
           CASE WHEN wiki IS NULL OR wiki = short THEN short ELSE wiki || ' (' || short || ')' END AS search
    FROM people)
  -- A person is offered in order of how much they played, so "jas" reaches Bumrah before a
  -- one-match namesake; everything else is alphabetical.
  SELECT 'batter' AS field, person_id AS value, label, search, batted AS played FROM named WHERE batted > 0
  UNION ALL SELECT 'bowler', person_id, label, search, bowled FROM named WHERE bowled > 0
  -- Anyone can field, so everyone is offered, the most-capped first.
  UNION ALL SELECT 'fielder', person_id, label, search, batted + bowled FROM named
  UNION ALL SELECT 'team', batting_team, batting_team, batting_team, 0 FROM deliveries GROUP BY 2
  UNION ALL SELECT 'opponent', batting_team, batting_team, batting_team, 0 FROM deliveries GROUP BY 2
  -- The grounds used most come first: Wankhede before Buffalo Park.
  UNION ALL SELECT 'venue', venue, venue, venue, count(DISTINCT match_id) FROM deliveries GROUP BY 2
  UNION ALL SELECT 'batter_nat', batter_nat, batter_nat, batter_nat, 0
    FROM deliveries WHERE batter_nat IS NOT NULL GROUP BY 2
  UNION ALL SELECT 'season', season::VARCHAR, season::VARCHAR, season::VARCHAR, 0
    FROM deliveries GROUP BY 2
  ORDER BY 1, 5 DESC, 3`;

export const optionsFrom = (rows: Record<string, unknown>[]): Options => {
  const out: Options = {};
  for (const r of rows) (out[r.field as FilterField] ??= [])
    .push({ value: String(r.value), label: String(r.label), search: String(r.search) });
  return out;
};


// ── the grammar ───────────────────────────────────────────────────────────────────────────────
/** The usual short codes. Everything else is a slug of its name. */
const CODES: Record<string, string> = {
  "Chennai Super Kings": "csk", "Mumbai Indians": "mi", "Royal Challengers Bengaluru": "rcb",
  "Kolkata Knight Riders": "kkr", "Sunrisers Hyderabad": "srh", "Delhi Capitals": "dc",
  "Punjab Kings": "pbks", "Rajasthan Royals": "rr", "Lucknow Super Giants": "lsg", "Gujarat Titans": "gt",
};
const slug = (s: string) =>
  s.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const hy = (s: string) => s.replace(/_/g, "-");
const say = (v: Scalar) => (typeof v === "boolean" ? (v ? "yes" : "no") : String(v));
const keyOf = (f: FilterField) => (f === "opponent" ? "vs" : hy(f));
const FIELD = new Map(FILTER_FIELDS.map((f) => [keyOf(f), f]));
/** A tracking parameter is not a question; ignoring it is not dropping a filter. */
const NOISE = /^(utm_.+|fbclid|gclid|ref)$/;

/** Anyone can be a batter or a bowler as far as a link goes: the chips offer only those who did. */
const pool = (f: FilterField, names: Options) => names[f === "batter" || f === "bowler" ? "fielder" : f] ?? [];
const tokenOf = (label: string) => CODES[label] ?? slug(label);
const indexes = new WeakMap<Option[], Map<string, Scalar[]>>();
/** Token -> what it can mean. A token that can mean two things is a decline, and `-<id>` says which. */
const index = (list: Option[]) => {
  let m = indexes.get(list);
  if (!m) {
    m = new Map();
    for (const o of list) m.set(tokenOf(o.label), [...(m.get(tokenOf(o.label)) ?? []), o.value]);
    for (const [t, vs] of [...m]) if (vs.length > 1) for (const v of vs) m.set(`${t}-${v}`, [v]);
    indexes.set(list, m);
  }
  return m;
};

const runs = (xs: number[]) => {
  const out: string[] = [];
  for (let i = 0; i < xs.length; ) {
    let j = i;
    while (xs[j + 1] === xs[j]! + 1) j++;
    out.push(j > i ? `${xs[i]}-${xs[j]}` : `${xs[i]}`);
    i = j + 1;
  }
  return out.join(",");
};

const token = (f: FilterField, v: Scalar, names: Options) => {
  const spec: FilterUi = FILTER_UI[f];
  const list = spec.data && !spec.num ? pool(f, names) : [];
  const label = list.find((o) => o.value === v)?.label;
  // A value the lists do not know is written as it is, and declines when read back.
  if (label === undefined) return encodeURIComponent(say(v));
  const t = tokenOf(label);
  return index(list).get(t)!.length > 1 ? `${t}-${v}` : t;
};

/** A null filter is an unset one. */
export const toSearch = (q: Query, names: Options): string => {
  const parts: [string, string][] = [];
  for (const [f, v] of Object.entries(q.filters) as [FilterField, Scalar | Scalar[] | undefined | null][]) {
    if (v == null) continue;
    const list = Array.isArray(v) ? v : [v];
    parts.push([keyOf(f), (FILTER_UI[f] as FilterUi).pair
      ? (list[0] === list[1] ? `${list[0]}` : list.join("-"))
      : list.every((x) => typeof x === "number") ? runs(list as number[]) : list.map((x) => token(f, x, names)).join(",")]);
  }
  const by = [q.groupBy && hy(q.groupBy), q.bySeason && "season"].filter(Boolean).join(",");
  if (by) parts.push(["by", by]);
  if (q.metric) parts.push(["stat", hy(q.metric)]);
  if (q.dir) parts.push(["dir", q.dir]);
  if (q.having) parts.push([`min-${hy(q.having.metric)}`, String(q.having.min)]);
  if (q.limit != null) parts.push(["top", String(q.limit)]);
  return parts.length ? `?${parts.map(([k, v]) => `${k}=${v}`).join("&")}` : "";
};

class Decline extends Error {}
const bad = (why: string): never => { throw new Decline(why); };

const one = (f: FilterField, tok: string, names: Options): Scalar => {
  const spec: FilterUi = FILTER_UI[f];
  const what = f.replace(/_/g, " ");
  if (spec.num) return /^\d+$/.test(tok) ? Number(tok) : bad(`"${tok}" is not a ${what}`);
  if (spec.options) return spec.options.find((o) => say(o) === tok) ?? bad(`"${tok}" is not a ${what}`);
  const vs = index(pool(f, names)).get(tok);
  if (!vs) return bad(`no ${what} is called "${tok}"`);
  return vs.length === 1 ? vs[0]! : bad(`"${tok}" is ${vs.length} different ${what}s, so the link must say which`);
};

/** A hyphenated name back to a key of `table`. */
const named = <T extends string>(t: string, table: object, what: string): T =>
  Object.hasOwn(table, t.replace(/-/g, "_")) ? (t.replace(/-/g, "_") as T) : bad(`"${t}" is not ${what}`);

const expand = (tok: string) => {
  const m = /^(\d+)-(\d+)$/.exec(tok);
  if (!m) return [tok];
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a <= b && b - a < 100 ? Array.from({ length: b - a + 1 }, (_, i) => String(a + i)) : bad(`"${tok}" is not a range`);
};

/** Read what `toSearch` wrote. `bad` is why a link cannot be read; `q` is then empty. */
export const fromSearch = (search: string, names: Options): { q: Query; bad?: string } => {
  const q: Query = { filters: {}, groupBy: null, metric: null };
  const seen = new Set<string>();
  try {
    for (const [key, raw] of new URLSearchParams(search)) {
      if (NOISE.test(key)) continue;
      if (seen.has(key)) bad(`"${key}" is given twice`);
      seen.add(key);
      const v = raw.toLowerCase();
      const toks = v.split(",");
      const f = FIELD.get(key);
      if (f) {
        const spec: FilterUi = FILTER_UI[f];
        const list = raw === "" ? [] : toks;
        if (spec.pair) {
          const ends = list.length === 1 ? list[0]!.split("-") : [];
          if (!ends.length || ends.length > 2) bad(`"${raw}" is not a range`);
          const [a, b = a] = ends.map((t) => one(f, t, names)) as number[];
          q.filters[f as "over"] = a! <= b! ? [a!, b!] : bad(`"${raw}" is not a range`);
        } else if (spec.many) {
          (q.filters as Record<string, unknown>)[f] = list.flatMap(expand).map((t) => one(f, t, names));
        } else {
          (q.filters as Record<string, unknown>)[f] = toks.length === 1 ? one(f, toks[0]!, names) : bad(`${key} wants one value`);
        }
      } else if (key === "by") {
        for (const t of toks) {
          if (t === "season") q.bySeason = true;
          else if (q.groupBy) bad("by names two groups");
          else q.groupBy = named<GroupBy>(t, GROUP_BY, "a group");
        }
      } else if (key === "stat") {
        q.metric = named<MetricId>(v, METRICS, "a stat");
      } else if (key === "dir") {
        q.dir = v === "asc" || v === "desc" ? v : bad(`dir is asc or desc, not "${raw}"`);
      } else if (key === "top") {
        q.limit = /^\d+$/.test(v) ? Number(v) : bad(`"${raw}" is not a number of rows`);
      } else if (key.startsWith("min-")) {
        q.having = { metric: named<MetricId>(key.slice(4), METRICS, "a stat"), min: /^\d+(\.\d+)?$/.test(v) ? Number(v) : bad(`"${raw}" is not a minimum`) };
      } else bad(`"${key}" is not in the vocabulary`);
    }
    return { q };
  } catch (e) {
    if (e instanceof Decline) return { q: { filters: {}, groupBy: null, metric: null }, bad: e.message };
    throw e;
  }
};
