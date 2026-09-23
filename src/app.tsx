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
 * Decision 11: the view is chosen by the shape of the result, never by the classifier. The four
 * views, and the `if`s that choose between them, are `Answer` in views.tsx.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
  FILTER_FIELDS, FILTER_UI, GROUP_BY, METRICS, grainOf, naturalDir,
  type FilterField, type FilterUi, type GroupBy, type MetricId, type Query,
} from "./query";
import { compile, roleOf } from "./sql";
import { boot, type Db, type Row } from "./db";
import { PEOPLE_SQL, classify, peopleFrom, type Classified, type People } from "./classify";
import { Answer, show, words } from "./views";

type Scalar = string | number | boolean;
/** `search` is what the user types; `label` is what the chip shows once they have picked. */
interface Option { value: Scalar; label: string; search?: string }
type Options = Partial<Record<FilterField, Option[]>>;

const METRIC_IDS = Object.keys(METRICS) as MetricId[];

// ── the query object, in the URL ──────────────────────────────────────────────────────────────
const EMPTY: Query = { filters: {}, groupBy: null, metric: null };
const isEmpty = (q: Query) => !q.metric && !q.groupBy && Object.keys(q.filters).length === 0;

/**
 * ponytail: JSON in the hash. A readable `#batter=kohli&over=19` shares better and is a codec's
 * worth of code — write it the day anyone reads one of these URLs rather than clicks it.
 *
 * A link can be hand-edited, so nothing in it is trusted: a name the vocabulary does not have, or
 * a chip holding the wrong kind of value, declines out loud instead of reaching the render.
 */
const readUrl = (): { q: Query; bad?: string } => {
  if (location.hash.length < 2) return { q: EMPTY };
  try {
    const raw = JSON.parse(decodeURIComponent(location.hash.slice(1))) as Query;
    const q: Query = { ...EMPTY, ...raw, filters: { ...raw.filters } };
    const unknown = [
      ...Object.keys(q.filters).filter((f) => !(f in FILTER_UI)),
      ...[q.groupBy].filter((g) => g && !(g in GROUP_BY)),
      ...[q.metric, q.having?.metric].filter((m) => m && !(m in METRICS)),
    ];
    if (unknown.length) return { q: EMPTY, bad: `${unknown.map((u) => `"${u}"`).join(", ")} is not in the vocabulary` };
    const wrong = (Object.entries(q.filters) as [FilterField, unknown][])
      .find(([f, v]) => Boolean((FILTER_UI[f] as FilterUi).many || (FILTER_UI[f] as FilterUi).pair) !== Array.isArray(v));
    if (wrong) return { q: EMPTY, bad: `the ${words(wrong[0])} chip holds the wrong kind of value` };
    if (q.having && typeof q.having.min !== "number") return { q: EMPTY, bad: "the at-least chip has no number" };
    return { q };
  } catch {
    return { q: EMPTY, bad: "the link is not a question this app wrote" };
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
/**
 * Chips move as objects: one arriving fades up from almost its size, one leaving goes quicker than
 * it came, and its neighbours slide into the gap rather than jumping. Short and unbouncy, because
 * a chip is edited dozens of times a session. `layout="position"` so a chip growing a token never
 * squashes. Press feedback is a CSS `:active`, not a JS gesture.
 */
const CHIP = {
  layout: "position",
  initial: { opacity: 0, scale: 0.96 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.96, transition: { duration: 0.1 } },
  transition: {
    duration: 0.18, ease: [0.23, 1, 0.32, 1],
    layout: { duration: 0.22, ease: [0.645, 0.045, 0.355, 1] },
  },
} as const;

function Chip({ name, id, onRemove, children }: { name: string; id: string; onRemove: () => void; children: ReactNode }) {
  return (
    <motion.span className="chip" data-chip={id} {...CHIP}>
      <span className="chip-name">{words(name)}</span>
      {children}
      <button className="chip-x" onClick={onRemove} aria-label={`remove ${words(name)} filter`}>×</button>
    </motion.span>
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
  const name = words(field);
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

// ── the theme ─────────────────────────────────────────────────────────────────────────────────
type Theme = "light" | "dark";
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const themeNow = (): Theme =>
  (document.documentElement.dataset.theme as Theme | undefined) ?? (systemDark.matches ? "dark" : "light");

/**
 * Follows the system until pressed, then remembers. The colours are all `light-dark()` in ui.css,
 * so a theme is one attribute on <html>, which index.html also sets before first paint. The swap
 * is a view transition — a crossfade where it exists, an instant change where it does not.
 */
function ThemeToggle() {
  const [theme, setTheme] = useState(themeNow);
  useEffect(() => {
    const follow = () => setTheme(themeNow());
    systemDark.addEventListener("change", follow);
    return () => systemDark.removeEventListener("change", follow);
  }, []);
  const next: Theme = theme === "dark" ? "light" : "dark";
  const flip = () => {
    const apply = () => {
      document.documentElement.dataset.theme = next;
      setTheme(next);
    };
    if (document.startViewTransition) document.startViewTransition(apply);
    else apply();
    try { localStorage.setItem("theme", next); } catch { /* private mode: it lasts this visit */ }
  };
  return (
    <button className="theme" onClick={flip} aria-label={`switch to the ${next} theme`} title={`${next} theme`}>
      {/* Keyed, so the new icon turns in (ui.css). */}
      <svg key={theme} viewBox="0 0 16 16" aria-hidden>
        {theme === "dark"
          ? <><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" /></>
          : <path d="M13.5 9.6A5.5 5.5 0 1 1 6.4 2.5a4.5 4.5 0 0 0 7.1 7.1z" />}
      </svg>
    </button>
  );
}

// ── the app ───────────────────────────────────────────────────────────────────────────────────
/** StrictMode mounts effects twice in dev, and duckdb only wants booting once. */
let booting: Promise<Db> | null = null;

/** The one real wait in the product, said step by step rather than spun. `boot` names the first two. */
const BOOT = ["downloading the database", "reading 19 seasons", "getting the chips ready"];

/** One of each view, so the empty state shows what the chips can hold. Ids as in cases.ts. */
const EXAMPLES: { text: string; view: string; q: Query }[] = [
  { text: "Kohli against left-arm pace", view: "a stat line",
    q: { filters: { batter: ["ba607b88"], bowler_arm: "left", bowler_kind: "pace" }, groupBy: null, metric: null } },
  { text: "Kohli, season by season", view: "a chart",
    q: { filters: { batter: ["ba607b88"] }, groupBy: "season", metric: null } },
  { text: "Most sixes in 2024", view: "a ranked table",
    q: { filters: { season: [2024] }, groupBy: "batter", metric: "sixes", limit: 10 } },
  { text: "Chahal to left- and right-handers", view: "a split",
    q: { filters: { bowler: ["57ee1fde"] }, groupBy: "batter_hand", metric: null } },
];

/** What the text box has to say about the question it last read. Any chip edit makes it stale. */
type Asked = { reading: true; text: string } | ({ reading: false; text: string; taken: string[] } & Classified);

export function App() {
  const [url] = useState(readUrl);
  const [q, setQ] = useState<Query>(url.q);
  const [broken, setBroken] = useState(url.bad);
  const [db, setDb] = useState<Db | null>(null);
  const [status, setStatus] = useState(BOOT[0]!);
  /** How much of the database has arrived, 0 to 1. Real bytes, so the bar never runs ahead. */
  const [loaded, setLoaded] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [data, setData] = useState<Options>({});
  /** Carries the query it answered: rows are read against that one, never the one being typed. */
  const [result, setResult] = useState<{ q: Query; sql?: string; rows?: Row[]; error?: string } | null>(null);
  const [people, setPeople] = useState<People>({});
  const [asked, setAsked] = useState<Asked | null>(null);
  /** A question typed while the data is still arriving runs the moment it lands. */
  const [pending, setPending] = useState<string | null>(null);
  const askBox = useRef<HTMLInputElement>(null);
  const addMenu = useRef<HTMLSelectElement>(null);
  /** The chip just added from the menu, so the keyboard lands inside it. */
  const fresh = useRef<string | null>(null);

  useEffect(() => {
    const onPop = () => { const u = readUrl(); setQ(u.q); setBroken(u.bad); };
    // "/" reaches the text box from anywhere, as on every site with a search box worth using.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || (e.target as HTMLElement).closest("input, select, textarea")) return;
      e.preventDefault();
      askBox.current?.focus();
      askBox.current?.select();
    };
    addEventListener("popstate", onPop);
    addEventListener("keydown", onKey);
    return () => { removeEventListener("popstate", onPop); removeEventListener("keydown", onKey); };
  }, []);

  useEffect(() => {
    (booting ??= boot(setStatus, setLoaded))
      .then(async (ready) => {
        setStatus(BOOT[2]!);
        setData(optionsFrom(await ready.query(OPTION_SQL)));
        setPeople(peopleFrom(await ready.query(PEOPLE_SQL)));
        setDb(ready);
      })
      .catch((e: Error) => setFailed(e.message));
  }, []);

  useEffect(() => {
    if (!db || isEmpty(q)) return setResult(null);
    let live = true;
    (async () => {
      let sql: string;
      try {
        sql = compile(q);
      } catch (e) {
        return live && setResult({ q, error: (e as Error).message });
      }
      try {
        const rows = await db.query(sql);
        if (live) setResult({ q, sql, rows });
      } catch (e) {
        if (live) setResult({ q, sql, error: (e as Error).message });
      }
    })();
    return () => { live = false; };
  }, [db, q]);

  useLayoutEffect(() => {
    if (!fresh.current) return;
    document.querySelector<HTMLElement>(`[data-chip="${fresh.current}"] :is(select, input)`)?.focus();
    fresh.current = null;
  }, [q]);

  // Any chip edit is a new question, so whatever the text box said about the last one is stale.
  const set = (next: Query) => { writeUrl(next); setQ(next); setAsked(null); setBroken(undefined); };
  /** Decision 14: typing replaces everything. There is no merge, so there is nothing to get wrong. */
  const ask = async (text: string) => {
    if (!text.trim()) return;
    if (!db) return setPending(text);
    setAsked({ reading: true, text });
    const read = await classify(text, people);
    set(read.query);
    setAsked({ ...read, reading: false, text, taken: [] });
  };
  useEffect(() => {
    if (db && pending) { setPending(null); void ask(pending); }
  }, [db, pending]);
  /** Decision 13: a below-bar answer is one click, not a dropped field. It keeps the other offers. */
  const take = (key: string) => {
    if (!asked || asked.reading) return;
    const taken = [...asked.taken, key];
    const next = asked.accept(taken);
    writeUrl(next);
    setQ(next);
    setAsked({ ...asked, taken, maybe: asked.maybe.filter((m) => m.key !== key) });
  };
  const decline = (key: string) =>
    asked && !asked.reading && setAsked({ ...asked, maybe: asked.maybe.filter((m) => m.key !== key) });
  const retype = (text: string) => {
    if (askBox.current) askBox.current.value = text;
    void ask(text);
  };

  const patch = (p: Partial<Query>) => set({ ...q, ...p });
  const setFilter = (f: FilterField, v: unknown) => patch({ filters: { ...q.filters, [f]: v } });
  // A removed chip takes the focus with it, so the keyboard goes back to the menu that adds one.
  const removing = (drop: () => void) => () => { drop(); requestAnimationFrame(() => addMenu.current?.focus()); };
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
    fresh.current = what;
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

  const read = asked && !asked.reading ? asked : null;
  const busy = Boolean(asked?.reading) || pending != null;

  return (
    <MotionConfig reducedMotion="user">
    {/* The page is a drawing sheet: two rails bound the column and a rule opens each section.
        All of it is borders in ui.css — nothing here draws a line. */}
    <div className="page">
      <header className="sheet">
        <div className="col masthead">
          {/* A fresh question, not a reload: the database is already warm. A modified click still
              opens a new tab, which is what the href is for. */}
          <a className="brand" href="./" onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            set(EMPTY);
            if (askBox.current) askBox.current.value = "";
            askBox.current?.focus();
          }}><span className="mark" aria-hidden />AskCric</a>
          <span className="meta">IPL 2008–2026<ThemeToggle /></span>
        </div>
      </header>

      <section className="sheet" aria-labelledby="ask-title">
        <div className="col" data-n="01" data-name="Ask">
          <p className="eyebrow">Sheet 01 · Ask</p>
          <h1 id="ask-title">Every IPL ball since 2008. <span>Ask it plainly.</span></h1>
          <p className="lede">
            Type a question in plain English. It becomes a row of chips you can read and correct,
            and the answer is worked out in your browser from the ball-by-ball record.
          </p>

          <form className="ask" onSubmit={(e) => {
            e.preventDefault();
            void ask(new FormData(e.currentTarget).get("q") as string);
          }}>
            <label className="field">
              <span className="tag">Ask</span>
              <input ref={askBox} name="q" type="search" autoFocus autoComplete="off" aria-label="ask a question"
                     aria-keyshortcuts="/" placeholder="Kohli against left-arm pace at the death" />
              <kbd aria-hidden>/</kbd>
            </label>
            <button type="submit" disabled={busy}>
              {asked?.reading ? "Reading…" : "Ask"}<kbd aria-hidden>↵</kbd>
            </button>
          </form>

          {/* The chips offer 736 batters and 19 seasons, and those lists are read out of the
              Parquet — so the builder waits for the same boot the answers do, in the same space. */}
          <div className="chips">
            <span className="tag">Chips</span>
            {!db ? <span className="waiting">{failed ? "—" : `${status}…`}</span> : (
              <div className="builder" aria-label="the question" role="group">
                <AnimatePresence initial={false}>
                  {(Object.keys(q.filters) as FilterField[]).map((f) => (
                    <Chip key={f} id={f} name={f} onRemove={removing(() => dropFilter(f))}>
                      <FilterValue field={f} value={q.filters[f]} data={data} onChange={(v) => setFilter(f, v)} />
                    </Chip>
                  ))}

                  {q.groupBy && (
                    <Chip key="groupBy" id="groupBy" name="one row per" onRemove={removing(() => patch({ groupBy: null, limit: null }))}>
                      <Pick label="one row per" value={q.groupBy} onChange={(v) => patch({ groupBy: v as GroupBy })}
                            options={Object.keys(GROUP_BY).map((g) => ({ value: g, label: words(g) }))} />
                    </Chip>
                  )}

                  {q.metric && (
                    <Chip key="metric" id="metric" name="ranked by" onRemove={removing(() => setMetric(null))}>
                      <Pick label="ranked by" value={q.metric} onChange={(v) => setMetric(v as MetricId)}
                            options={METRIC_IDS.map((m) => ({ value: m, label: words(m) }))} />
                    </Chip>
                  )}

                  {q.metric && q.dir && (
                    <Chip key="dir" id="dir" name="order" onRemove={removing(() => patch({ dir: null }))}>
                      <Pick label="order" value={q.dir} onChange={(v) => patch({ dir: v as "asc" | "desc" })}
                            options={[{ value: "desc", label: "highest first" }, { value: "asc", label: "lowest first" }]} />
                    </Chip>
                  )}

                  {q.having && (
                    <Chip key="at least" id="at least" name="at least" onRemove={removing(() => patch({ having: null }))}>
                      <input type="number" min={1} value={q.having.min} aria-label="minimum"
                             onChange={(e) => patch({ having: { ...q.having!, min: Math.max(1, Number(e.target.value) || 1) } })} />
                      <Pick label="qualifier" value={q.having.metric}
                            onChange={(v) => patch({ having: { ...q.having!, metric: v as MetricId } })}
                            options={sameGrain.map((m) => ({ value: m, label: words(m) }))} />
                    </Chip>
                  )}

                  {q.limit != null && (
                    <Chip key="top" id="top" name="top" onRemove={removing(() => patch({ limit: null }))}>
                      <input type="number" min={1} max={100} value={q.limit} aria-label="how many rows"
                             onChange={(e) => patch({ limit: Math.min(100, Math.max(1, Number(e.target.value) || 1)) })} />
                    </Chip>
                  )}

                  {/* Decision 13: what the model was torn about opens as a chip showing its first guess. */}
                  {read?.maybe.map((m) => (
                    <motion.span key={`maybe-${m.key}`} className="chip maybe" {...CHIP}>
                      <span className="chip-name">{({ groupBy: "one row per", metric: "ranked by", dir: "order" } as Record<string, string>)[m.key] ?? words(m.key)}</span>
                      <span>{words(m.label)}?</span>
                      <span className="sure">{Math.round(m.confidence * 100)}%</span>
                      <button className="use" onClick={() => take(m.key)}>use</button>
                      <button className="chip-x" onClick={() => decline(m.key)} aria-label={`dismiss ${m.label}`}>×</button>
                    </motion.span>
                  ))}

                  <motion.span key="controls" className="controls" layout="position" transition={CHIP.transition}>
                    <select ref={addMenu} className="add" value="" aria-label="add a chip" onChange={(e) => e.target.value && add(e.target.value)}>
                      <option value="">+ add</option>
                      {unset.map((u) => <option key={u} value={u}>{words(u)}</option>)}
                    </select>
                    {!isEmpty(q) && <button className="clear" onClick={() => set(EMPTY)}>clear</button>}
                  </motion.span>
                </AnimatePresence>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="sheet answer-sheet" aria-label="the answer">
        <div className="col" data-n="02" data-name="Answer">
          <p className="eyebrow">Sheet 02 · Answer</p>

          {/* Everything the app has to admit sits in one place, above whatever it answered. */}
          {read?.error && (
            <p className="hint" role="status">
              The model could not be reached, so only the parts that need none — names, seasons, overs
              — were filled in. The chips can do the rest.
            </p>
          )}
          {read?.unknown.map((u) => (
            <p className="hint" role="status" key={u.word}>
              No player is called “{u.word}”, so nobody was filtered on.{" "}
              <button onClick={() => retype(read.text.replace(u.word, u.canonical))}>ask about {u.canonical}</button>
            </p>
          ))}
          {pooled && (
            <p className="hint">
              {(pooled.v as Scalar[]).length} {words(pooled.f)}s are added together into one row.{" "}
              <button onClick={() => patch({ groupBy: pooled.spec.splitBy! })}>give each one its own row</button>
            </p>
          )}
          {broken && <p className="decline" role="status">That link does not fit the vocabulary: {broken}.</p>}
          {result?.error && (
            <p className="decline" role="status">That question does not fit the vocabulary: {result.error}.</p>
          )}

          {!db && (
            <div className="boot" aria-label="loading">
              {failed ? (
                <p className="decline" role="alert">The database did not start — {failed}. Reloading usually fixes it.</p>
              ) : (
                <ol role="status">
                  {BOOT.map((step, i) => {
                    const at = BOOT.indexOf(status);
                    return <li key={step} className={i < at ? "done" : i === at ? "now" : ""}>{step}</li>;
                  })}
                </ol>
              )}
              {/* Outside the live list, so a screen reader hears the steps and not every percent. */}
              {!failed && (
                <div className="load" role="progressbar" aria-label="database downloaded"
                     aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(loaded * 100)}>
                  <span className="track"><i style={{ "--k": loaded } as CSSProperties} /></span>
                  <span className="pct">{Math.round(loaded * 100)}%</span>
                </div>
              )}
              <p>
                {pending ? "Your question runs the moment the data is in." :
                  "The first visit downloads about 9MB — the database and all 19 seasons — and then every answer is instant."}
              </p>
            </div>
          )}

          {db && isEmpty(q) && (
            <div className="empty">
              <p>
                {read ? "Nothing in that question fits the vocabulary yet, so nothing ran. Build it out of " +
                        "chips instead — and this is exactly the question worth telling us about. Or start from one of these:"
                      : "Ask a question above, or build one out of chips. A few to start from:"}
              </p>
              <ul className="examples">
                {EXAMPLES.map((x) => (
                  <li key={x.text}>
                    <button onClick={() => set(x.q)}><span>{x.view}</span>{x.text}</button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result?.rows && (
            <Answer rows={result.rows} q={result.q}
                    means={result.q.groupBy ? `one row per ${words(result.q.groupBy)}`
                                            : "one row: everything that matched, added together"} />
          )}

          {result?.sql && (
            <details className="sql">
              <summary>the SQL this ran</summary>
              <pre>{result.sql}</pre>
            </details>
          )}
        </div>
      </section>

      <footer className="sheet">
        <div className="col">
          Match data from <a href="https://cricsheet.org">Cricsheet</a>, under ODC-BY. Runs entirely in your browser.
        </div>
      </footer>
    </div>
    </MotionConfig>
  );
}
