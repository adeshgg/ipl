/**
 * The answer, drawn. Decision 11: the view is chosen by the shape of the rows and the query that
 * produced them — never by the classifier, and there is no view field on the query object to
 * disagree with the rows. Four `if`s, in `Answer`:
 *
 *   one row                           a stat line, and where a batter's runs came from
 *   rows keyed by season              a season chart: bars for a total, a line for a rate
 *   two or three rows, no top-N       a comparison: a radar, and the numbers side by side
 *   anything else                     the ranked table, its ranked column drawn as bars
 *
 * Nothing is measured in JS. A bar is a `scale` of a box the browser already laid out, and the two
 * SVGs draw in a fixed viewBox that CSS sizes — an SVG drawn at a measured width once left its bars
 * standing over the wrong seasons.
 */
import type { CSSProperties } from "react";
import { motion, useReducedMotion } from "motion/react";
import { METRICS, naturalDir, type MetricId, type Query } from "./query";
import { bundleOf } from "./sql";
import type { Cell, Row } from "./db";

export const show = (v: string | number | boolean) => (typeof v === "boolean" ? (v ? "yes" : "no") : String(v));
/** `batter_hand` is a field; "batter hand" is what a person reads. */
export const words = (s: string) => s.replace(/_/g, " ");

const figure = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const cell = (v: Cell, isKey: boolean) =>
  v === null ? "—" : typeof v === "number" && !isKey ? figure.format(v) : show(v);
const numeric = (v: Cell | undefined) => (typeof v === "number" ? v : 0);
const EASE = [0.23, 1, 0.32, 1] as const;

/** An overlaid chart past three series cannot keep them apart for a colour-blind reader. */
const SERIES = 3;

/**
 * What the columns of one row are. The statistics are the bundle `sql.ts` selected; everything
 * else is what a row is about. A person id says nothing once `name` is beside it.
 */
const columnsOf = (rows: Row[], q: Query) => {
  const all = Object.keys(rows[0]!);
  const stats = bundleOf(q).filter((m) => all.includes(m));
  const keys = all.filter((c) => !stats.includes(c as MetricId) && c !== "name");
  const idOnly = keys.length === 1 && all.includes("name");
  return { keys, stats, shown: idOnly ? ["name", ...stats] : all };
};
/** The metric asked for leads; with none asked for, the first of the bundle does. */
const leadOf = (stats: MetricId[], q: Query) => (q.metric && stats.includes(q.metric) ? q.metric : stats[0]!);
const titleOf = (r: Row, keys: string[]) => show(r.name ?? keys.map((k) => show(r[k] ?? "—")).join(" · "));

export function Answer({ rows, q, means }: { rows: Row[]; q: Query; means: string }) {
  if (!rows.length) return <p className="empty">No rows — every delivery was filtered out.</p>;
  const view =
    rows.length === 1 ? "stat"
    : q.groupBy === "season" ? "season"
    : rows.length <= SERIES && q.limit == null && q.groupBy !== "team_innings" ? "compare"
    : "table";
  return (
    // Keyed by view, so a new kind of answer remounts and plays its entrance (ui.css) once.
    <div key={view} className="answer" data-view={view}>
      <p className="count">{rows.length} {rows.length === 1 ? "row" : "rows"} · {means}</p>
      {view === "stat" ? <StatLine row={rows[0]!} q={q} />
        : view === "season" ? <SeasonChart rows={rows} q={q} />
        : view === "compare" ? <Compare rows={rows} q={q} />
        : <Ranked rows={rows} q={q} />}
    </div>
  );
}

// ── one row ───────────────────────────────────────────────────────────────────────────────────
function StatLine({ row, q }: { row: Row; q: Query }) {
  const { keys, stats } = columnsOf([row], q);
  const lead = leadOf(stats, q);
  return (
    <section className="stat" aria-label="the answer">
      {(row.name != null || keys.length > 0) && <h2>{titleOf(row, keys)}</h2>}
      <dl>
        {[lead, ...stats.filter((c) => c !== lead)].map((c) => (
          <div key={c} className={c === lead ? "lead" : ""}>
            <dt>{words(c)}</dt>
            <dd>{cell(row[c]!, false)}</dd>
          </div>
        ))}
      </dl>
      <RunSources row={row} />
    </section>
  );
}

/**
 * A batter's runs split three ways, as one stacked bar. It needs only the bundle's own columns, so
 * it appears wherever the row has them and nowhere else. A four is four runs off the bat, all-run
 * or not, which is what `fours` counts.
 */
function RunSources({ row }: { row: Row }) {
  if (!("fours" in row) || !("sixes" in row)) return null;
  const runs = numeric(row.runs), sixes = 6 * numeric(row.sixes), fours = 4 * numeric(row.fours);
  if (!runs || sixes + fours > runs) return null;
  const parts = [
    { label: "in sixes", runs: sixes },
    { label: "in fours", runs: fours },
    { label: "run between the wickets", runs: runs - sixes - fours },
  ];
  const pct = (n: number) => `${Math.round((n / runs) * 100)}%`;
  return (
    <figure className="sources">
      <figcaption>where the runs came from</figcaption>
      <div className="stack" role="img" aria-label={parts.map((p) => `${pct(p.runs)} ${p.label}`).join(", ")}>
        {parts.map((p, s) => <i key={p.label} data-s={s} style={{ flexGrow: p.runs }} />)}
      </div>
      <ul className="legend">
        {parts.map((p, s) => (
          <li key={p.label} data-s={s}>
            <b>{pct(p.runs)}</b> {p.label} <span>{figure.format(p.runs)} runs</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

// ── rows keyed by season ──────────────────────────────────────────────────────────────────────
/** Round up to 1, 2 or 5 times a power of ten, so the axis reads 0 / 250 / 500 and not 0 / 243. */
const niceStep = (span: number, ticks = 4) => {
  const raw = span / ticks || 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 5, 10].find((m) => m * p >= raw) ?? 10) * p;
};

/**
 * One series, so no legend — the caption names it. Plain HTML in a grid: one column per season,
 * and a season with no row is a gap, not a zero. A total is bars from zero, which grow in and morph
 * between answers with a CSS transition. A rate is a line, because a rate does not stack: its axis
 * hugs the values, and the line is an SVG stretched over the same grid (`preserveAspectRatio`
 * none), so column i's centre is x = i + ½ in both and the dots, which are HTML, stay round.
 */
function SeasonChart({ rows, q }: { rows: Row[]; q: Query }) {
  const { stats } = columnsOf(rows, q);
  const column = leadOf(stats, q);
  const rate = "rate" in METRICS[column];

  const bySeason = new Map(rows.map((r) => [Number(r.season), r[column]]));
  const years = [...bySeason.keys()];
  const first = Math.min(...years), last = Math.max(...years);
  const seasons = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const value = (s: number) => { const v = bySeason.get(s); return typeof v === "number" ? v : null; };
  const present = seasons.map(value).filter((v): v is number => v !== null);
  const peak = Math.max(0, ...present), low = Math.min(...present);
  const step = niceStep(rate ? peak - low : peak);
  const floor = rate ? Math.max(0, Math.floor(low / step) * step) : 0;
  const top = Math.max(floor + step, Math.ceil(peak / step) * step);
  const at = (v: number) => (v - floor) / (top - floor);
  const pct = (v: number) => `${at(v) * 100}%`;
  const best = seasons.find((s) => value(s) === peak);

  // A gap in the seasons lifts the pen, so the line never draws through a season with no row.
  const line = seasons.map((s, i) => {
    const v = value(s);
    if (v === null) return "";
    return `${value(s - 1) === null || i === 0 ? "M" : "L"}${i + 0.5} ${(100 - at(v) * 100).toFixed(2)}`;
  }).join("");

  return (
    <figure className={`chart ${rate ? "is-line" : "is-bars"}`}>
      <figcaption>{words(column)}, season by season</figcaption>
      <div className="plot" role="img"
           aria-label={`${words(column)} by season, ${first} to ${last}. Highest ${best}: ${figure.format(peak)}.`}>
        {Array.from({ length: Math.round((top - floor) / step) + 1 }, (_, i) => floor + i * step).map((t) => (
          <span key={t} className="tick" style={{ bottom: pct(t) }}>{figure.format(t)}</span>
        ))}
        {rate && (
          <svg className="line" viewBox={`0 0 ${seasons.length} 100`} preserveAspectRatio="none" aria-hidden>
            {/* Keyed by what it draws, so a new answer wipes its line in again instead of jumping. */}
            <path key={line} d={line} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        <ol className="bars">
          {seasons.map((s) => {
            const v = value(s);
            return (
              <li key={s} data-season={s} data-value={v ?? ""} className={s === best || s === last ? "said" : ""}>
                {v !== null && (rate
                  ? <i className="dot" style={{ bottom: pct(v) }} />
                  : <i className="bar" style={{ "--k": at(v) } as CSSProperties} />)}
                <b className="value" style={{ bottom: pct(v ?? floor) }}>{v === null ? "—" : figure.format(v)}</b>
                <span className="year">{`'${String(s).slice(2)}`}</span>
              </li>
            );
          })}
        </ol>
      </div>
      {/* Tooltips enhance, never gate: every number is here without a pointer. */}
      <details className="numbers">
        <summary>the numbers</summary>
        <Ranked rows={[...rows].sort((a, b) => Number(a.season) - Number(b.season))} q={{ ...q, metric: null }} />
      </details>
    </figure>
  );
}

// ── two or three rows ─────────────────────────────────────────────────────────────────────────
/**
 * The rows the question named, side by side: Kohli and Rohit, Chahal to left- and right-handers,
 * pace against spin. The radar gives the shape at a glance and the table gives every number, with
 * a bar per cell against the larger of the row. The table's header is the legend, and hovering a
 * series anywhere lifts it everywhere (ui.css).
 */
function Compare({ rows: ranked, q }: { rows: Row[]; q: Query }) {
  const { keys, stats } = columnsOf(ranked, q);
  const rows = inNamedOrder(ranked, keys[0]!, q);
  const lead = leadOf(stats, q);
  const order = [lead, ...stats.filter((m) => m !== lead)];
  const names = rows.map((r) => titleOf(r, keys));
  const peak = (m: MetricId) => Math.max(...rows.map((r) => numeric(r[m])));
  return (
    <div className="compare">
      {order.length >= 3 && <Radar rows={rows} stats={order} names={names} peak={peak} />}
      <div className="scroll">
        <table className="versus">
          <thead>
            <tr>
              <th />
              {names.map((n, s) => <th key={s} data-s={s} className="num"><i className="swatch" />{n}</th>)}
            </tr>
          </thead>
          <tbody>
            {order.map((m) => (
              <tr key={m} className={m === lead && q.metric ? "sorted" : ""}>
                <th scope="row">
                  {words(m)}
                  {naturalDir(m) === "asc" && <span className="better"> lower is better</span>}
                </th>
                {rows.map((r, s) => (
                  <td key={s} data-s={s} className="num">
                    {cell(r[m]!, false)}
                    <span className="meter" aria-hidden>
                      <i style={{ "--k": peak(m) ? numeric(r[m]) / peak(m) : 0 } as CSSProperties} />
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * A colour belongs to its series, never to its rank: re-ranking Kohli and Rohit by strike rate
 * must not repaint them. So the series run in the order the question named them — the ids in the
 * filter the group splits — and otherwise in the order of their keys, which never changes.
 */
const inNamedOrder = (rows: Row[], key: string, q: Query) => {
  const named = q.groupBy ? (q.filters as Record<string, unknown>)[q.groupBy] : undefined;
  const at = (r: Row) => (Array.isArray(named) ? named.indexOf(r[key]) : -1);
  return [...rows].sort((a, b) => at(a) - at(b) || String(a[key]).localeCompare(String(b[key])));
};

const R = 92;
/**
 * Every spoke runs from zero to the larger value on it, so the outer ring is whoever leads that
 * statistic and the shapes compare in ratio rather than in rank. Outward is always "more", even
 * for economy, because flipping one spoke would make the shape lie about the number beside it.
 *
 * The shapes grow out of the centre and morph between answers. That is motion's `d`, since no CSS
 * animates a path in Safari, and `MotionConfig`'s reduced-motion switch leaves `d` alone — hence
 * the hook.
 */
function Radar({ rows, stats, names, peak }: {
  rows: Row[]; stats: MetricId[]; names: string[]; peak: (m: MetricId) => number;
}) {
  const still = useReducedMotion();
  const angle = (i: number) => -Math.PI / 2 + (2 * Math.PI * i) / stats.length;
  const at = (i: number, r: number): [number, number] => [r * Math.cos(angle(i)), r * Math.sin(angle(i))];
  const path = (pts: [number, number][]) => `M${pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z`;
  const ring = (k: number) => path(stats.map((_, i) => at(i, R * k)));
  const shape = (r: Row) => stats.map((m, i) => at(i, peak(m) ? (R * numeric(r[m])) / peak(m) : 0));
  const centre = path(stats.map(() => [0, 0]));
  const move = (s: number) => ({ duration: still ? 0 : 0.55, ease: EASE, delay: still ? 0 : s * 0.06 });

  return (
    <svg className="radar" viewBox="-180 -118 360 236" role="img"
         aria-label={`${names.join(" against ")}, on ${stats.map(words).join(", ")}. The numbers are in the table.`}>
      {[0.25, 0.5, 0.75, 1].map((k) => <path key={k} className="ring" d={ring(k)} />)}
      {stats.map((m, i) => {
        const [x, y] = at(i, R), [lx, ly] = at(i, R + 12);
        const side = Math.abs(lx) < 1 ? "middle" : lx > 0 ? "start" : "end";
        return (
          <g key={m}>
            <line className="spoke" x1={0} y1={0} x2={x} y2={y} />
            <text x={lx} y={ly} textAnchor={side} dominantBaseline={ly < -R ? "auto" : ly > R ? "hanging" : "middle"}>
              {words(m)}
            </text>
          </g>
        );
      })}
      {rows.map((r, s) => (
        <g key={names[s]! + s} className="series" data-s={s}>
          <motion.path initial={{ d: centre }} animate={{ d: path(shape(r)) }} transition={move(s)} />
          {shape(r).map(([x, y], i) => (
            <motion.circle key={stats[i]} r={3.25} initial={{ cx: 0, cy: 0 }} animate={{ cx: x, cy: y }} transition={move(s)} />
          ))}
        </g>
      ))}
    </svg>
  );
}

// ── anything else ─────────────────────────────────────────────────────────────────────────────
/**
 * Leaderboards and long splits. A rank only when something is ranked, and then the ranked column
 * carries a bar from zero against the leader, so the gap between first and tenth reads without
 * doing arithmetic. For economy the leader has the shortest bar — it is a length, not a score.
 */
function Ranked({ rows, q }: { rows: Row[]; q: Query }) {
  const { keys, shown: all } = columnsOf(rows, q);
  const ranked = q.metric && all.includes(q.metric) ? q.metric : null;
  // What it is ranked by sits beside who is ranked, so a phone never scrolls to find it.
  const who = all.filter((c) => keys.includes(c) || c === "name");
  const shown = ranked ? [...who, ranked, ...all.filter((c) => !who.includes(c) && c !== ranked)] : all;
  // Level on the metric is level in rank — 1, 2, 2, 4 — so a tie never reads as an order.
  const rank = (i: number) => rows.findIndex((r) => r[ranked!] === rows[i]![ranked!]) + 1;
  const head = (c: string) => (c === "name" ? words(q.groupBy === "team_innings" ? "team" : q.groupBy ?? c) : words(c));
  const num = (c: string) => typeof rows[0]![c] === "number" && !keys.includes(c);
  const peak = ranked ? Math.max(...rows.map((r) => numeric(r[ranked]))) : 0;
  const cls = (c: string) => `${num(c) ? "num" : ""}${c === ranked ? " sorted" : ""}`;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {ranked && <th className="num rank">#</th>}
            {shown.map((c) => (
              <th key={c} className={cls(c)}
                  aria-sort={c === ranked ? ((q.dir ?? naturalDir(ranked as MetricId)) === "asc" ? "ascending" : "descending") : undefined}>
                {head(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {ranked && <td className="num rank">{rank(i)}</td>}
              {shown.map((c) => (
                <td key={c} className={cls(c)}>
                  {c === ranked && peak > 0 && (
                    <span className="meter" aria-hidden><i style={{ "--k": numeric(r[c]) / peak } as CSSProperties} /></span>
                  )}
                  {cell(r[c]!, keys.includes(c))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
