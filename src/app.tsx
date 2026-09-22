/**
 * The chips. Build order step 3, and the whole product until step 4 adds the text box.
 *
 * Decision 13: every set field of the query object is an editable chip, and the menu that adds
 * one is built from `FILTER_UI` in query.ts rather than written per field — so the chips already
 * cover the entire query space, including the parts no corpus question has asked for yet.
 *
 * Decision 7: the query object is the application state and it lives in the URL, so every answer
 * is a link.
 *
 * Decision 15: nothing fillable means nothing runs. An empty query renders the builder and an
 * empty state, never a confident table answering a question nobody asked.
 *
 * Step 4 put the text box on top. It is the one place a model is used, and it only ever calls
 * `set()` — the same door a chip goes through. Delete the `classify` import and the <form>, and
 * everything else here still works.
 *
 * The result is one plain table on purpose. The three views — stat line, ranked table, chart,
 * chosen by the shape of the result and not by a model — are build order step 5.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  FILTER_FIELDS, FILTER_UI, GROUP_BY, METRICS, grainOf, naturalDir,
  type FilterField, type FilterUi, type GroupBy, type MetricId, type Query,
} from "./query";
import { compile, roleOf } from "./sql";
import { boot, type Db, type Row } from "./db";
import { PEOPLE_SQL, classify, type People } from "./classify";

type Scalar = string | number | boolean;
/** `search` is what the user types; `label` is what the chip shows once they have picked. */
interface Option { value: Scalar; label: string; search?: string }
type Options = Partial<Record<FilterField, Option[]>>;

const METRIC_IDS = Object.keys(METRICS) as MetricId[];
const show = (v: Scalar) => (typeof v === "boolean" ? (v ? "yes" : "no") : String(v));

// ── the query object, in the URL ──────────────────────────────────────────────────────────────
const EMPTY: Query = { filters: {}, groupBy: null, metric: null };
const isEmpty = (q: Query) => !q.metric && !q.groupBy && Object.keys(q.filters).length === 0;

/**
 * ponytail: JSON in the hash. A readable `#batter=kohli&over=19` shares better and is a codec's
 * worth of code — write it the day anyone reads one of these URLs rather than clicks it.
 */
const readUrl = (): Query => {
  try {
    if (location.hash.length < 2) return EMPTY;
    return { ...EMPTY, ...(JSON.parse(decodeURIComponent(location.hash.slice(1))) as Query) };
  } catch {
    return EMPTY;
  }
};
// replaceState, not pushState: a number chip writes on every keystroke, and nobody wants to
// press back eleven times to undo typing "500".
const writeUrl = (q: Query) =>
  history.replaceState(null, "", isEmpty(q) ? location.pathname : `#${encodeURIComponent(JSON.stringify(q))}`);

// ── the options a chip can offer ──────────────────────────────────────────────────────────────
/**
 * The five filters whose options are the data itself — 964 people, 15 franchises, 19 seasons,
 * the nationalities. Reading them out of the Parquet means no gazetteer file can fall out of step
 * with what the ETL actually wrote.
 */
const OPTION_SQL = `
  WITH people AS (
    SELECT person_id, any_value(name) AS short, any_value(full_name) AS wiki,
           count(*) FILTER (runs IS NOT NULL) AS batted,
           count(*) FILTER (balls_bowled IS NOT NULL) AS bowled
    FROM innings_player GROUP BY 1),
  named AS (
    -- Searching has to match both, because Cricsheet writes "V Suryavanshi" and Wikipedia
    -- writes "Vaibhav Sooryavanshi", and a person may type either half of either one.
    SELECT person_id, batted, bowled, coalesce(wiki, short) AS label,
           CASE WHEN wiki IS NULL OR wiki = short THEN short ELSE wiki || ' (' || short || ')' END AS search
    FROM people)
  SELECT 'batter' AS field, person_id AS value, label, search FROM named WHERE batted > 0
  UNION ALL SELECT 'bowler', person_id, label, search FROM named WHERE bowled > 0
  UNION ALL SELECT 'team', batting_team, batting_team, batting_team FROM deliveries GROUP BY 2
  UNION ALL SELECT 'batter_nat', batter_nat, batter_nat, batter_nat
    FROM deliveries WHERE batter_nat IS NOT NULL GROUP BY 2
  UNION ALL SELECT 'season', season::VARCHAR, season::VARCHAR, season::VARCHAR
    FROM deliveries GROUP BY 2
  ORDER BY 1, 3`;

const optionsFrom = (rows: Row[]): Options => {
  const out: Options = {};
  for (const r of rows) (out[r.field as FilterField] ??= [])
    .push({ value: String(r.value), label: String(r.label), search: String(r.search) });
  return out;
};

const optionsFor = (field: FilterField, data: Options): Option[] => {
  const spec: FilterUi = FILTER_UI[field];
  if (spec.options) return spec.options.map((v) => ({ value: v, label: show(v) }));
  const raw = data[field] ?? [];
  return spec.num ? raw.map((o) => ({ ...o, value: Number(o.value) })) : raw;
};

const blankValue = (field: FilterField, data: Options): unknown => {
  const spec: FilterUi = FILTER_UI[field];
  if (spec.pair) return [1, 20];
  if (spec.many) return [];
  return optionsFor(field, data)[0]?.value ?? null;
};

/** A qualifier has to stand on the same table as the metric, so its default follows the grain. */
const qualifierFor = (q: Query): MetricId =>
  grainOf(q) === "innings_player" ? "innings" : roleOf(q) === "bowling" ? "balls_bowled" : "balls_faced";

// ── the pieces a chip is made of ──────────────────────────────────────────────────────────────
function Chip({ name, onRemove, children }: { name: string; onRemove: () => void; children: ReactNode }) {
  return (
    <span className="chip">
      <span className="chip-name">{name.replace(/_/g, " ")}</span>
      {children}
      <button className="chip-x" onClick={onRemove} aria-label={`remove ${name.replace(/_/g, " ")} filter`}>×</button>
    </span>
  );
}

function Pick({ label, value, options, onChange }: {
  label: string; value: Scalar; options: Option[]; onChange: (v: string) => void;
}) {
  return (
    <select aria-label={label} value={String(value)} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
    </select>
  );
}

/** One chip's value editor, entirely decided by `FILTER_UI`. There is no per-field branch here. */
function FilterValue({ field, value, data, onChange }: {
  field: FilterField; value: unknown; data: Options; onChange: (v: unknown) => void;
}) {
  const spec: FilterUi = FILTER_UI[field];
  const opts = optionsFor(field, data);
  const name = field.replace(/_/g, " ");
  const cast = (raw: string): Scalar =>
    typeof opts[0]?.value === "number" ? Number(raw)
    : typeof opts[0]?.value === "boolean" ? raw === "true" : raw;

  if (spec.pair) {
    const [from, to] = value as [number, number];
    return (
      <>
        <Pick label={`${name} from`} value={from} options={opts}
              onChange={(v) => onChange([Number(v), Math.max(Number(v), to)])} />
        <span className="chip-to">to</span>
        <Pick label={`${name} to`} value={to} options={opts}
              onChange={(v) => onChange([Math.min(from, Number(v)), Number(v)])} />
      </>
    );
  }

  if (spec.many) {
    const chosen = (value as Scalar[]) ?? [];
    const left = opts.filter((o) => !chosen.includes(o.value));
    const labelOf = (v: Scalar) => opts.find((o) => o.value === v)?.label ?? String(v);
    return (
      <>
        {chosen.map((v) => (
          <span className="token" key={String(v)}>
            {labelOf(v)}
            <button onClick={() => onChange(chosen.filter((x) => x !== v))}
                    aria-label={`remove ${labelOf(v)}`}>×</button>
          </span>
        ))}
        {left.length > 24 ? (
          <>
            {/* 964 people is what <datalist> is for: native typeahead, keyboard included. */}
            <input list={`dl-${field}`} placeholder={`add ${name}`} aria-label={`add ${name}`}
                   onChange={(e) => {
                     // ponytail: two people sharing a display name resolve to the first one.
                     const hit = opts.find((o) => (o.search ?? o.label) === e.target.value);
                     if (!hit) return;
                     onChange([...chosen, hit.value]);
                     e.target.value = "";
                   }} />
            <datalist id={`dl-${field}`}>
              {left.map((o) => <option key={String(o.value)} value={o.search ?? o.label} />)}
            </datalist>
          </>
        ) : (
          <select value="" aria-label={`add ${name}`}
                  onChange={(e) => e.target.value && onChange([...chosen, cast(e.target.value)])}>
            <option value="">add…</option>
            {left.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
          </select>
        )}
      </>
    );
  }

  return <Pick label={name} value={value as Scalar} options={opts} onChange={(v) => onChange(cast(v))} />;
}

// ── the app ───────────────────────────────────────────────────────────────────────────────────
/** StrictMode mounts effects twice in dev, and duckdb only wants booting once. */
let booting: Promise<Db> | null = null;

export function App() {
  const [q, setQ] = useState<Query>(readUrl);
  const [db, setDb] = useState<Db | null>(null);
  const [status, setStatus] = useState("starting");
  const [data, setData] = useState<Options>({});
  const [result, setResult] = useState<{ sql?: string; rows?: Row[]; error?: string } | null>(null);
  const [people, setPeople] = useState<People>({});
  /** null until the first question is typed; then what the text box has to say about it. */
  const [asked, setAsked] = useState<{ reading: boolean; error?: string } | null>(null);

  useEffect(() => {
    const onPop = () => setQ(readUrl());
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    (booting ??= boot(setStatus))
      .then(async (ready) => {
        setData(optionsFrom(await ready.query(OPTION_SQL)));
        setPeople(Object.fromEntries((await ready.query(PEOPLE_SQL)).map((r) => [r.name, r.id])));
        setDb(ready);
      })
      .catch((e: Error) => setStatus(`the database did not start — ${e.message}`));
  }, []);

  useEffect(() => {
    if (!db || isEmpty(q)) return setResult(null);
    let live = true;
    (async () => {
      let sql: string;
      try {
        sql = compile(q);
      } catch (e) {
        return live && setResult({ error: (e as Error).message });
      }
      try {
        const rows = await db.query(sql);
        if (live) setResult({ sql, rows });
      } catch (e) {
        if (live) setResult({ sql, error: (e as Error).message });
      }
    })();
    return () => { live = false; };
  }, [db, q]);

  // Any chip edit is a new question, so whatever the text box said about the last one is stale.
  const set = (next: Query) => { writeUrl(next); setQ(next); setAsked(null); };
  /** Decision 14: typing replaces everything. There is no merge, so there is nothing to get wrong. */
  const ask = async (text: string) => {
    if (!text.trim()) return;
    setAsked({ reading: true });
    const { query, error } = await classify(text, people);
    set(query);
    setAsked({ reading: false, error });
  };
  const patch = (p: Partial<Query>) => set({ ...q, ...p });
  const setFilter = (f: FilterField, v: unknown) => patch({ filters: { ...q.filters, [f]: v } });
  const dropFilter = (f: FilterField) => {
    const { [f]: _gone, ...rest } = q.filters;
    patch({ filters: rest });
  };
  /** A metric at another grain takes its qualifier with it; corpus.ts calls that mismatch a bug. */
  const setMetric = (m: MetricId | null) => {
    const next: Query = { ...q, metric: m };
    if (!m || (next.having && METRICS[next.having.metric].grain !== grainOf(next))) next.having = null;
    if (!m) next.dir = null;
    set(next);
  };

  const unset = [
    ...FILTER_FIELDS.filter((f) => q.filters[f] === undefined),
    ...(q.groupBy ? [] : ["groupBy"]),
    ...(q.metric ? [] : ["metric"]),
    ...(q.metric && !q.dir ? ["dir"] : []),
    ...(q.metric && !q.having ? ["at least"] : []),
    ...(q.groupBy && q.limit == null ? ["top"] : []),
  ];
  const add = (what: string) => {
    if (what === "groupBy") return patch({ groupBy: "batter" });
    if (what === "metric") return setMetric(roleOf(q) === "bowling" ? "wickets" : "runs");
    if (what === "dir") return patch({ dir: q.metric && naturalDir(q.metric) === "desc" ? "asc" : "desc" });
    if (what === "at least") return patch({ having: { metric: qualifierFor(q), min: 200 } });
    if (what === "top") return patch({ limit: 10 });
    setFilter(what as FilterField, blankValue(what as FilterField, data));
  };

  const grain = grainOf(q);
  const sameGrain = METRIC_IDS.filter((m) => METRICS[m].grain === grain);

  /**
   * There is no `versus` chip, because decision 8 deleted that field: two ids in one filter and a
   * group on that role IS the comparison, and two ids in two filters IS the head-to-head. What
   * was missing is that a pooled chip looked identical to a split one, so it now says which it is.
   */
  const pooled = (Object.keys(q.filters) as FilterField[])
    .map((f) => ({ f, spec: FILTER_UI[f] as FilterUi, v: q.filters[f] }))
    .find(({ spec, v }) => spec.splitBy && Array.isArray(v) && v.length > 1 && q.groupBy !== spec.splitBy);

  return (
    <main>
      <header>
        <h1>AskCric</h1>
        <p>19 seasons of the IPL. Ask in plain English, then correct any chip.</p>
      </header>

      {db && (
        <form className="ask" onSubmit={(e) => {
          e.preventDefault();
          void ask(new FormData(e.currentTarget).get("q") as string);
        }}>
          <input name="q" type="search" autoFocus autoComplete="off" aria-label="ask a question"
                 placeholder="Kohli against left-arm pace at the death" />
          <button type="submit" disabled={asked?.reading}>{asked?.reading ? "reading…" : "ask"}</button>
        </form>
      )}
      {asked?.error && (
        <p className="hint" role="status">
          The model could not be reached, so only the parts that need none — names, seasons, overs
          — were filled in. The chips can do the rest.
        </p>
      )}

      {/* The chips offer 736 batters and 19 seasons, and those lists are read out of the
          Parquet — so the builder waits for the same boot the answers do. */}
      {db && <section className="builder" aria-label="the question">
        {(Object.keys(q.filters) as FilterField[]).map((f) => (
          <Chip key={f} name={f} onRemove={() => dropFilter(f)}>
            <FilterValue field={f} value={q.filters[f]} data={data} onChange={(v) => setFilter(f, v)} />
          </Chip>
        ))}

        {q.groupBy && (
          <Chip name="one row per" onRemove={() => patch({ groupBy: null, limit: null })}>
            <Pick label="one row per" value={q.groupBy} onChange={(v) => patch({ groupBy: v as GroupBy })}
                  options={Object.keys(GROUP_BY).map((g) => ({ value: g, label: g.replace(/_/g, " ") }))} />
          </Chip>
        )}

        {q.metric && (
          <Chip name="ranked by" onRemove={() => setMetric(null)}>
            <Pick label="ranked by" value={q.metric} onChange={(v) => setMetric(v as MetricId)}
                  options={METRIC_IDS.map((m) => ({ value: m, label: m.replace(/_/g, " ") }))} />
          </Chip>
        )}

        {q.metric && q.dir && (
          <Chip name="order" onRemove={() => patch({ dir: null })}>
            <Pick label="order" value={q.dir} onChange={(v) => patch({ dir: v as "asc" | "desc" })}
                  options={[{ value: "desc", label: "highest first" }, { value: "asc", label: "lowest first" }]} />
          </Chip>
        )}

        {q.having && (
          <Chip name="at least" onRemove={() => patch({ having: null })}>
            <input type="number" min={1} value={q.having.min} aria-label="minimum"
                   onChange={(e) => patch({ having: { ...q.having!, min: Math.max(1, Number(e.target.value) || 1) } })} />
            <Pick label="qualifier" value={q.having.metric}
                  onChange={(v) => patch({ having: { ...q.having!, metric: v as MetricId } })}
                  options={sameGrain.map((m) => ({ value: m, label: m.replace(/_/g, " ") }))} />
          </Chip>
        )}

        {q.limit != null && (
          <Chip name="top" onRemove={() => patch({ limit: null })}>
            <input type="number" min={1} max={100} value={q.limit} aria-label="how many rows"
                   onChange={(e) => patch({ limit: Math.min(100, Math.max(1, Number(e.target.value) || 1)) })} />
          </Chip>
        )}

        <select className="add" value="" aria-label="add a chip" onChange={(e) => e.target.value && add(e.target.value)}>
          <option value="">+ add…</option>
          {unset.map((u) => <option key={u} value={u}>{u.replace(/_/g, " ")}</option>)}
        </select>

        {!isEmpty(q) && <button className="clear" onClick={() => set(EMPTY)}>clear</button>}
      </section>}

      {pooled && (
        <p className="hint">
          {(pooled.v as Scalar[]).length} {pooled.f.replace(/_/g, " ")}s are added together into one
          row.{" "}
          <button onClick={() => patch({ groupBy: pooled.spec.splitBy! })}>
            give each one its own row
          </button>
        </p>
      )}

      {!db && <p className="status" role="status">{status}…</p>}

      {db && isEmpty(q) && asked && !asked.reading && (
        <p className="empty">
          Nothing in that question fits the vocabulary yet, so nothing ran. Build it out of chips
          instead — and this is exactly the question worth telling us about.
        </p>
      )}

      {db && isEmpty(q) && !asked && (
        <p className="empty">
          Nothing to ask yet. Add a chip — <em>batter</em>, then <em>bowler kind</em> — and the
          answer appears as you go.
        </p>
      )}

      {result?.error && (
        <p className="decline" role="status">
          That question does not fit the vocabulary: {result.error}.
        </p>
      )}

      {result?.rows && (
        <Answer rows={result.rows}
                means={q.groupBy ? `one row per ${q.groupBy.replace(/_/g, " ")}`
                                 : "one row: everything that matched, added together"} />
      )}

      {result?.sql && (
        <details className="sql">
          <summary>the SQL this ran</summary>
          <pre>{result.sql}</pre>
        </details>
      )}

      <footer>
        Match data from <a href="https://cricsheet.org">Cricsheet</a>, under ODC-BY.
      </footer>
    </main>
  );
}

function Answer({ rows, means }: { rows: Row[]; means: string }) {
  const [first] = rows;
  if (!first) return <p className="empty">No rows — every delivery was filtered out.</p>;
  const columns = Object.keys(first);
  return (
    <>
      <table>
        <thead>
          <tr>{columns.map((c) => <th key={c} className={typeof first[c] === "number" ? "num" : ""}>{c.replace(/_/g, " ")}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c} className={typeof r[c] === "number" ? "num" : ""}>{r[c] === null ? "—" : show(r[c]!)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="count">{rows.length} {rows.length === 1 ? "row" : "rows"} · {means}</p>
    </>
  );
}
