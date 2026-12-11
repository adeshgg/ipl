/**
 * The answer, drawn. Decision 11: the view is chosen by the shape of the rows and the query that
 * produced them — never by the classifier, and there is no view field on the query object to
 * disagree with the rows. Four `if`s, in `Answer`:
 *
 *   one row                           a stat line: where a batter's runs came from, a side's record as a pie
 *   rows keyed by season              a season chart: bars for a total, a line for a rate, one per group
 *   two or three rows, or named ones  a comparison: a radar, and the numbers side by side
 *   anything else                     the ranked table, its ranked column drawn as bars above it
 *
 * Past five series there is a panel each on one scale rather than a sixth colour, so any number
 * of named players still gets its lines and its radar.
 *
 * Beside the answer, the other half of the same question when it adds something: a stat line or a
 * comparison draws its seasons underneath, and a season chart sums its seasons underneath. Same
 * filters, one key more or one fewer — `app.tsx` runs both, and nothing here asks for anything.
 *
 * Nothing is measured in JS. A bar is a `scale` of a box the browser already laid out, and the two
 * SVGs draw in a fixed viewBox that CSS sizes — an SVG drawn at a measured width once left its bars
 * standing over the wrong seasons.
 */
import { useState, type CSSProperties, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { FILTER_UI, GROUP_BY, METRICS, naturalDir, type MetricId, type Query } from "./query";
import { bundleOf, roleOf } from "./sql";
import type { Cell, Row } from "./db";

export const show = (v: string | number | boolean) => (typeof v === "boolean" ? (v ? "yes" : "no") : String(v));
/** `batter_hand` is a field; "batter hand" is what a person reads. */
export const words = (s: string) => s.replace(/_/g, " ");

const figure = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const cell = (v: Cell, isKey: boolean) =>
  v === null ? "–" : typeof v === "number" && !isKey ? figure.format(v) : show(v);
const numeric = (v: Cell | undefined) => (typeof v === "number" ? v : 0);
const EASE = [0.23, 1, 0.32, 1] as const;

/**
 * Five colours are all the palette has that a colour-blind reader can still tell apart, every pair
 * against every other (ui.css). Past five each series gets a panel of its own on one shared scale
 * (small multiples), up to a panel per franchise. Past that it is a list, and a list is the table.
 */
const SERIES = 5;
const PANELS = 16;
/** A ranked list short enough to draw as bars without the chart becoming the table again. */
const DRAWN = 30;

/** How many ids the question named in the filter its group splits: Kohli, Rohit, Gill and Pant. */
const namedIn = (q: Query) => {
  const g = q.groupBy ? GROUP_BY[q.groupBy] : null;
  const own = g && "own" in g ? (q.filters as Record<string, unknown>)[g.own] : undefined;
  return Array.isArray(own) ? own.length : 0;
};
/**
 * Rows the question asked to see side by side, not a list to rank: two or three of anything, or
 * however many players the chips named. A top-N, or an innings list, is ranked. `app.tsx` asks the
 * same thing before it fetches the seasons to draw underneath.
 */
export const comparable = (rows: Row[], q: Query) =>
  q.limit == null && q.groupBy !== "team_innings" && q.groupBy !== "player_innings" &&
  (rows.length <= 3 || (namedIn(q) > 0 && rows.length <= PANELS));

/**
 * What the columns of one row are. The statistics are the bundle `sql.ts` selected; everything
 * else is what a row is about. A person id or a match id says nothing once `name` is beside it, so
 * it is never shown — a season and an opponent still say something, so they are.
 */
const columnsOf = (rows: Row[], q: Query) => {
  const all = Object.keys(rows[0]!);
  const stats = bundleOf(q).filter((m) => all.includes(m));
  const keys = all.filter((c) => !stats.includes(c as MetricId) && c !== "name");
  const named = all.includes("name");
  const ids = named ? keys.filter((k) => k !== "season" && k !== "opponent") : [];
  const shown = named ? ["name", ...keys.filter((k) => !ids.includes(k)), ...stats] : all;
  return { keys, ids, stats, shown };
};
/** The metric asked for leads; with none asked for, the first of the bundle does. */
const leadOf = (stats: MetricId[], q: Query) => (q.metric && stats.includes(q.metric) ? q.metric : stats[0]!);
// An innings is 1 or 2 in the data and "batting first" or "chasing" to whoever reads it.
const titleOf = (r: Row, keys: string[]) =>
  show(r.name ?? keys.map((k) => (k === "innings" ? (r[k] === 1 ? "batting first" : "chasing") : show(r[k] ?? "–"))).join(" · "));
/** What tells one series from another: the group's id, else its key. Season is the x-axis, never a series. */
const seriesKeyOf = (keys: string[], ids: string[]) => ids[0] ?? keys.find((k) => k !== "season");

/** What the answer can change about the question. Both go through the chips' own door. */
export interface Acts { metric(m: MetricId): void; sort(m: MetricId): void }

export function Answer({ rows, q, means, trend, total, act }: {
  rows: Row[]; q: Query; means: string; trend?: Row[]; total?: Row[]; act: Acts;
}) {
  if (!rows.length) return <p className="empty">{q.having ? "No rows. Nothing reached the minimum." : "No rows. Every delivery was filtered out."}</p>;
  const { keys, ids } = columnsOf(rows, q);
  const sk = seriesKeyOf(keys, ids);
  const lines = sk ? new Set(rows.map((r) => r[sk])).size : 1;
  // Each season's leader is a list per season, whoever it is: ranked, not a line per leader.
  const view =
    rows.length === 1 ? "stat"
    : q.bySeason ? (q.limit == null && lines <= PANELS ? "season" : "table")
    : comparable(rows, q) ? "compare"
    : "table";
  // Seasons are worth drawing beside one row or a comparison only when there are two of them.
  const seasons = trend && new Set(trend.map((r) => r.season)).size > 1 ? trend : null;
  const pooled: Query = { ...q, bySeason: false };
  return (
    // Keyed by view, so a new kind of answer remounts and plays its entrance (ui.css) once.
    <div key={view} className="answer" data-view={view}>
      <p className="count">{rows.length} {rows.length === 1 ? "row" : "rows"} · {means}</p>
      {view === "stat" ? <StatLine row={rows[0]!} q={q} />
        : view === "season" ? <SeasonChart rows={rows} q={q} act={act} />
        : view === "compare" ? <Compare rows={rows} q={q} />
        : <Ranked rows={rows} q={q} act={act} />}
      {(view === "stat" || view === "compare") && seasons && (
        <SeasonChart rows={seasons} q={{ ...q, bySeason: true }} act={act} />
      )}
      {view === "season" && total?.length === 1 && <StatLine row={total[0]!} q={pooled} heading="every season together" />}
      {view === "season" && total && total.length > 1 && comparable(total, pooled) && (
        <section className="together" aria-label="every season together">
          <h3>every season together</h3>
          <Compare rows={total} q={pooled} />
        </section>
      )}
    </div>
  );
}

// ── one row ───────────────────────────────────────────────────────────────────────────────────
function StatLine({ row, q, heading }: { row: Row; q: Query; heading?: string }) {
  const { keys, ids, stats } = columnsOf([row], q);
  const lead = leadOf(stats, q);
  const about = keys.filter((k) => !ids.includes(k));
  const sides = sidesOf(row, q);
  return (
    <section className="stat" aria-label={heading ?? "the answer"}>
      {heading ? <h3>{heading}</h3>
        : row.name != null || about.length > 0 ? <h2>{titleOf(row, about)}</h2>
        : sides && <h2>{sides.them ? `${sides.us} v ${sides.them}` : sides.us}</h2>}
      {sides && <Record row={row} {...sides} />}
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

/**
 * One side's record (a team filter holding one franchise, and the team bundle) as a pie, because
 * won, lost and no result are the whole of the matches and nothing else is. The pie leads, and
 * every slice has its count and share beside it, since a pie alone cannot tell 20 from 19.
 */
const sidesOf = (row: Row, q: Query) => {
  const us = q.filters.team, them = q.filters.opponent;
  return us?.length === 1 && "losses" in row && "wins" in row ? { us: us[0]!, them: them?.length === 1 ? them[0]! : null } : null;
};

const RING = 44, BAND = 14, AROUND = 2 * Math.PI * RING;
function Record({ row, us, them }: { row: Row; us: string; them: string | null }) {
  const played = numeric(row.matches), won = numeric(row.wins), lost = numeric(row.losses);
  if (!played) return null;
  // Colour follows the side: the team named first is always the first colour, its opponent the
  // second, and a washout is no one's, so it is grey.
  const parts = [
    { label: `${us} won`, n: won, s: 0 },
    { label: them ? `${them} won` : "lost", n: lost, s: 1 },
    { label: "no result", n: played - won - lost, s: null },
  ].filter((p) => p.n > 0);
  const pct = (n: number) => `${Math.round((n / played) * 100)}%`;
  // A 2px gap of paper between slices, as between any two fills; none when one slice is the lot.
  const gap = parts.length > 1 ? 1.5 : 0;
  let from = 0;
  return (
    <figure className="record">
      <svg className="donut" viewBox="-60 -60 120 120" role="img"
           aria-label={`${played} matches: ${parts.map((p) => `${p.label} ${p.n}`).join(", ")}.`}>
        <g transform="rotate(-90)">
          {parts.map((p) => {
            const len = (p.n / played) * AROUND;
            const arc = (
              <circle key={p.label} className="part" r={RING} strokeWidth={BAND} data-s={p.s ?? undefined}
                      style={{ "--len": Math.max(0, len - gap), "--off": -from } as CSSProperties} />
            );
            from += len;
            return arc;
          })}
        </g>
        <text className="total" y={4}>{played}</text>
        <text className="unit" y={16}>matches</text>
      </svg>
      <ul>
        {parts.map((p) => (
          <li key={p.label} data-s={p.s ?? undefined}>
            <span>{p.label}</span>
            <b>{p.n}</b>
            <i>{pct(p.n)}</i>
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
 * One series per group, in the order the question named them, over one column per season. Plain
 * HTML in a grid, and a season with no row is a gap, not a zero. A total is bars from zero, side by
 * side when there is more than one series, which grow in and morph between answers with a CSS
 * transition. A rate is a line, because a rate does not stack: its axis hugs the values, and the
 * lines are an SVG stretched over the same grid (`preserveAspectRatio` none), so column i's centre
 * is x = i + ½ in both and the dots, which are HTML, stay round.
 *
 * Up to five series share one plot, a colour each. Past five, each gets a panel of its own in the
 * accent, on the same axis so the panels compare by height, and a rate's panel keeps everyone else
 * as faint lines behind it: who it is, and where it stands, without a sixth colour.
 *
 * The buttons above it pick the statistic drawn, which is the query's metric — so the chips, the
 * link and the stat line all follow.
 */
function SeasonChart({ rows, q, act }: { rows: Row[]; q: Query; act?: Acts }) {
  const { keys, ids, stats } = columnsOf(rows, q);
  const column = leadOf(stats, q);
  const rate = "rate" in METRICS[column];
  const sk = seriesKeyOf(keys, ids);
  const firsts = sk ? [...new Map(rows.map((r) => [r[sk], r])).values()] : [rows[0]!];
  const series = (sk ? inNamedOrder(firsts, sk, q) : firsts)
    .map((r) => ({ id: sk ? r[sk]! : null, name: titleOf(r, sk ? [sk] : []) }));
  const panels = series.length > SERIES;

  const cells = new Map(rows.map((r) => [`${sk ? String(r[sk]) : ""}|${Number(r.season)}`, r[column]]));
  const value = (id: Cell, s: number) => { const v = cells.get(`${id ?? ""}|${s}`); return typeof v === "number" ? v : null; };
  const years = rows.map((r) => Number(r.season));
  const first = Math.min(...years), last = Math.max(...years);
  const seasons = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const present = series.flatMap((x) => seasons.map((s) => value(x.id, s))).filter((v): v is number => v !== null);
  const peak = Math.max(0, ...present), low = Math.min(...present);
  const step = niceStep(rate ? peak - low : peak, panels ? 3 : 4);
  const floor = rate ? Math.max(0, Math.floor(low / step) * step) : 0;
  const top = Math.max(floor + step, Math.ceil(peak / step) * step);
  const at = (v: number) => (v - floor) / (top - floor);
  const pct = (v: number) => `${at(v) * 100}%`;

  // A gap in the seasons lifts the pen, so a line never draws through a season with no row.
  const line = (id: Cell) => seasons.map((s, i) => {
    const v = value(id, s);
    if (v === null) return "";
    return `${i === 0 || value(id, s - 1) === null ? "M" : "L"}${i + 0.5} ${(100 - at(v) * 100).toFixed(2)}`;
  }).join("");

  /** One plot of these series, over the shared axis. `behind` are drawn faint, for context. */
  const plot = (drawn: typeof series, behind: typeof series = []) => {
    const many = drawn.length > 1;
    // One series takes the accent; several take their fixed series colours (ui.css).
    const tint = (i: number) => (many ? { "data-s": i } : {});
    const own = seasons.map((s) => value(drawn[0]!.id, s));
    const high = Math.max(...own.filter((v): v is number => v !== null));
    const best = seasons[own.indexOf(high)];
    return (
      <div className="plot" role="img"
           aria-label={`${words(column)} by season, ${first} to ${last}` +
                       (many ? `, for ${drawn.map((x) => x.name).join(" and ")}.`
                        : `${panels ? ` for ${drawn[0]!.name}` : ""}. Highest ${best}: ${figure.format(high)}.`)}>
        {Array.from({ length: Math.round((top - floor) / step) + 1 }, (_, i) => floor + i * step).map((t) => (
          <span key={t} className="tick" style={{ bottom: pct(t) }}>{figure.format(t)}</span>
        ))}
        {rate && (
          <svg className="line" viewBox={`0 0 ${seasons.length} 100`} preserveAspectRatio="none" aria-hidden>
            {behind.map((x) => <path key={String(x.id)} className="ghost" d={line(x.id)} vectorEffect="non-scaling-stroke" />)}
            {/* Keyed by what it draws, so a new answer wipes its line in again instead of jumping. */}
            {drawn.map((x, i) => <path key={`${i}${line(x.id)}`} d={line(x.id)} vectorEffect="non-scaling-stroke" {...tint(i)} />)}
          </svg>
        )}
        <ol className="bars">
          {seasons.map((s, n) => {
            const v = own[n]!;
            return (
              // A panel is too narrow to label two seasons, so it says only its best.
              <li key={s} data-season={s} data-value={many ? undefined : v ?? ""}
                  className={!many && (s === best || (!panels && s === last)) ? "said" : ""}>
                {rate
                  ? drawn.map((x, i) => {
                      const y = value(x.id, s);
                      return y !== null && <i key={i} className="dot" style={{ bottom: pct(y) }} {...tint(i)} />;
                    })
                  : (
                    <span className="group" style={{ "--n": drawn.length } as CSSProperties}>
                      {drawn.map((x, i) => {
                        const y = value(x.id, s);
                        return <i key={i} className="bar" style={{ "--k": y === null ? 0 : at(y) } as CSSProperties} {...tint(i)} />;
                      })}
                    </span>
                  )}
                {many ? (
                  <span className="values">
                    {drawn.map((x, i) => {
                      const y = value(x.id, s);
                      return <b key={i} data-s={i}>{y === null ? "–" : figure.format(y)}</b>;
                    })}
                  </span>
                ) : (
                  <b className="value" style={{ bottom: pct(v ?? floor) }}>{v === null ? "–" : figure.format(v)}</b>
                )}
                <span className="year">{`'${String(s).slice(2)}`}</span>
              </li>
            );
          })}
        </ol>
      </div>
    );
  };

  return (
    <figure className={`chart ${rate ? "is-line" : "is-bars"}${series.length > 1 && !panels ? " is-many" : ""}${panels ? " is-panels" : ""}`}>
      <figcaption>
        <span>{words(column)}, season by season{panels && " · one scale"}</span>
        {series.length > 1 && !panels && (
          <span className="key">
            {series.map((x, i) => <span key={String(x.id)} data-s={i}><i className="swatch" />{x.name}</span>)}
          </span>
        )}
      </figcaption>
      {act && stats.length > 1 && (
        <div className="picker" role="group" aria-label="the statistic drawn">
          {stats.map((m) => <button key={m} aria-pressed={m === column} onClick={() => act.metric(m)}>{words(m)}</button>)}
        </div>
      )}
      {panels ? (
        <div className="panels">
          {series.map((x) => (
            <section key={String(x.id)} className="panel" aria-label={x.name}>
              <h4>{x.name}</h4>
              {plot([x], rate ? series.filter((o) => o !== x) : [])}
            </section>
          ))}
        </div>
      ) : plot(series)}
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
 *
 * Past five, a radar each, every spoke on the same scale, and the table grows a column per player
 * with no colour to match. Below three statistics there is no shape to draw, so the statistic that
 * leads is drawn as bars instead.
 */
function Compare({ rows: ranked, q }: { rows: Row[]; q: Query }) {
  const { keys, ids, stats } = columnsOf(ranked, q);
  const key = ids[0] ?? keys[0]!;
  const rows = inNamedOrder(ranked, key, q);
  const lead = leadOf(stats, q);
  const order = [lead, ...stats.filter((m) => m !== lead)];
  const names = rows.map((r) => titleOf(r, [key]));
  const peak = (m: MetricId) => Math.max(...rows.map((r) => numeric(r[m])));
  const panels = rows.length > SERIES;
  const tint = (s: number) => (panels ? {} : { "data-s": s });
  return (
    <div className={`compare${panels ? " is-panels" : ""}`}>
      {order.length < 3 ? <Bars rows={rows} metric={lead} tint={!panels} label={(_, i) => names[i]} />
        : panels ? (
          <div className="radars">
            {rows.map((r, s) => (
              <figure key={names[s]! + s} className="panel">
                <figcaption>{names[s]}</figcaption>
                <Radar rows={[r]} stats={order} names={[names[s]!]} peak={peak} />
              </figure>
            ))}
          </div>
        ) : <Radar rows={rows} stats={order} names={names} peak={peak} />}
      <div className="scroll">
        <table className="versus">
          <thead>
            <tr>
              <th />
              {names.map((n, s) => <th key={s} {...tint(s)} className="num name">{!panels && <i className="swatch" />}{n}</th>)}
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
                  <td key={s} {...tint(s)} className="num">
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
  // A split nobody named runs in the order the game does: powerplay, middle, death.
  const named = q.groupBy ? (q.filters as Record<string, unknown>)[q.groupBy] ??
    (FILTER_UI as Record<string, { options?: readonly unknown[] }>)[q.groupBy]?.options : undefined;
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
        <g key={names[s]! + s} className="series" data-s={rows.length > 1 ? s : undefined}>
          <motion.path initial={{ d: centre }} animate={{ d: path(shape(r)) }} transition={move(s)} />
          {shape(r).map(([x, y], i) => (
            <motion.circle key={stats[i]} r={3.25} initial={{ cx: 0, cy: 0 }} animate={{ cx: x, cy: y }} transition={move(s)} />
          ))}
        </g>
      ))}
    </svg>
  );
}

/**
 * One statistic as horizontal bars from zero against the largest, a row per answer row with its
 * name at the left and its number at the right, so a long name never collides with a bar and the
 * gap between first and tenth reads without arithmetic. For economy the leader has the shortest
 * bar: a length, not a score, and the caption says lower is better.
 */
function Bars({ rows, metric, label, then, tint }: {
  rows: Row[]; metric: MetricId; label: (r: Row, i: number) => ReactNode; then?: string; tint?: boolean;
}) {
  const peak = Math.max(...rows.map((r) => numeric(r[metric])));
  return (
    <figure className="hbars">
      <figcaption>{words(metric)}{naturalDir(metric) === "asc" && " · lower is better"}</figcaption>
      <ol>
        {rows.map((r, i) => (
          <li key={i} {...(tint ? { "data-s": i } : {})}>
            <span className="who">{label(r, i)}</span>
            <span className="track" aria-hidden><i style={{ "--k": peak ? numeric(r[metric]) / peak : 0 } as CSSProperties} /></span>
            <b>{cell(r[metric]!, false)}{then && <span>/{cell(r[then]!, false)}</span>}</b>
          </li>
        ))}
      </ol>
    </figure>
  );
}

// ── the answer in a sentence ──────────────────────────────────────────────────────────────────
/** A person's full name from their id, or undefined. `app.tsx` has them, as the options the chips offer. */
export type Namer = (field: string, id: string) => string | undefined;

const LIST = new Intl.ListFormat("en");
/** How a fan writes one figure: "159 runs", "1 six", but "strike rate 147.22", a rate before its number. */
const said = (c: string, v: Cell) => {
  const n = cell(v, false), w = words(c);
  if (c in METRICS && "rate" in METRICS[c as MetricId]) return `${w} ${n}`;
  return `${n} ${v === 1 && c !== "innings" ? w.replace(/^sixes/, "six").replace(/^(\w+?)s\b/, "$1") : w}`;
};
const WHEN: Record<string, string> = {
  powerplay: "in the powerplay", middle: "in the middle overs", death: "at the death",
  league: "in league games", playoffs: "in the playoffs", final: "in the final",
};
/** Statistics a fan reaches for first, so a four-figure line says who was out and not only how many fours. */
const GIST: MetricId[] = ["runs", "balls_faced", "dismissals", "strike_rate", "wickets", "runs_conceded", "economy", "matches", "wins", "losses"];

/**
 * What the filters say, in words: who the answer is about, and what it holds under. It is null for
 * any filter without a sentence here (a left-arm bowler, an over) and for a player filter beside a
 * group, where the statistic is that player's and not the row's. A half-described question is a
 * verdict about a different question, and a sentence is worth sharing only if it is the right one.
 */
function scope(q: Query, name: Namer) {
  const f = q.filters as Record<string, unknown>;
  if (Object.keys(f).some((k) => !["batter", "bowler", "team", "opponent", "venue", "season", "stage", "phase"].includes(k))) return null;
  // The filter a group splits holds the rows' own names, so it is not said twice.
  const BAD = "\0";
  const said = (k: string) => (q.groupBy === k ? [] : [f[k] ?? []].flat())
    .map((v) => (k === "batter" || k === "bowler" ? name(k, String(v)) ?? BAD : String(v)));
  const [batter, bowler, team, opponent, venue, season] = ["batter", "bowler", "team", "opponent", "venue", "season"].map(said);
  const players = [batter, bowler].filter((p) => p!.length).map((p) => LIST.format(p!));
  if (q.groupBy && players.length) return null;
  const sides = q.groupBy || players.length;
  const who = sides ? players.join(" vs ") : [team, opponent].filter((s) => s!.length).map((s) => LIST.format(s!)).join(" vs ");
  const tail = [
    sides && team!.length && `for ${LIST.format(team!)}`,
    sides && opponent!.length && `against ${LIST.format(opponent!)}`,
    venue!.length && `at ${LIST.format(venue!)}`,
    season!.length && `in ${LIST.format(season!)}`,
    WHEN[f.stage as string], WHEN[f.phase as string],
  ].filter(Boolean).join(" ");
  // A floor changes who can top the list: 6.58 an over is the best economy among those who bowled 500 balls.
  const floor = q.having ? `with at least ${q.having.min} ${words(q.having.metric)}` : "";
  return `${who}${tail}`.includes(BAD) ? null : { who, tail, floor };
}

/**
 * One line for the answer on screen, for sharing: "Virat Kohli vs Jasprit Bumrah: runs 159, balls
 * faced 108, ...", "Most sixes in the IPL: Chris Gayle, 357.". Every number is a cell the answer
 * shows, formatted as it shows it. Null when there is no honest line: a chart, a filter the line
 * cannot word, more than three rows to compare, a tie among too many.
 */
export function verdict(rows: Row[], q: Query, name: Namer): string | null {
  const s = scope(q, name);
  if (!s || !rows.length || q.bySeason) return null;
  const { keys, ids, stats } = columnsOf(rows, q);
  const lead = leadOf(stats, q);
  const field = { batter: "batter", bowler: "bowler", fielder: "fielder", player_of_match: "fielder",
                  player_innings: roleOf(q) === "bowling" ? "bowler" : "batter" }[q.groupBy as string];
  // A person's id sits under whatever the grain calls it: "batter", or "person_id" at the innings grain.
  const idColumn = ["person_id", "batter", "bowler", "fielder", "player_of_match"].find((c) => keys.includes(c));
  const who = (r: Row) => (field && idColumn ? name(field, String(r[idColumn])) : undefined) ??
    titleOf(r, keys.filter((k) => !ids.includes(k) && !["season", "opponent", "match_id", "innings"].includes(k)));
  const put = (...parts: (string | false)[]) => parts.filter(Boolean).join(" ");
  const about = put(s.tail, s.floor);

  if (rows.length === 1) {
    const r = rows[0]!;
    const title = q.groupBy ? who(r) : s.who || "The IPL";
    const order = [lead, ...GIST, ...stats].filter((c, i, all) => stats.includes(c) && r[c] != null && all.indexOf(c) === i);
    for (const n of [4, 3, 2, 1]) {
      const line = `${put(title, about)}: ${order.slice(0, n).map((c) => said(c, r[c]!)).join(", ")}.`;
      if (line.length <= 170) return line;
    }
    return null;
  }
  if (comparable(rows, q)) {
    const own = q.groupBy && "own" in GROUP_BY[q.groupBy];
    const key = seriesKeyOf(keys, ids);
    if (!own || rows.length > 3 || !key) return null;
    const named = inNamedOrder(rows, key, q);
    return `${put(named.map(who).join(" vs "), about)} on ${words(lead)}: ${named.map((r) => cell(r[lead]!, false)).join(" to ")}.`;
  }

  const m = q.metric;
  if (!m || !stats.includes(m)) return null;
  const dir = q.dir ?? naturalDir(m);
  const best = "rate" in METRICS[m]
    ? `${dir === "desc" ? "Highest" : "Lowest"} ${words(m).replace(/^highest /, "")}`
    : `${dir === "desc" ? "Most" : "Fewest"} ${words(m)}`;
  const innings = q.groupBy === "player_innings" || q.groupBy === "team_innings";
  const then = (METRICS[m] as { then?: string }).then;
  const level = rows.filter((r) => r[m] === rows[0]![m] && (!then || r[then] === rows[0]![then]));
  if (level.length > 3) return null;
  const value = `${cell(rows[0]![m]!, false)}${innings && then ? `/${cell(rows[0]![then]!, false)}` : ""}`;
  return `${put(best, innings && "in an innings", s.tail || !innings && "in the IPL", s.floor)}: ${LIST.format(level.map(who))}, ${value}.`;
}

// ── anything else ─────────────────────────────────────────────────────────────────────────────
/** Below this a table is short enough to read; past it, a box finds a name in it. */
const FINDABLE = 12;

/**
 * Leaderboards and long splits. A rank only when something is ranked, and then the ranked column
 * is drawn: as a bar chart above the table when the list is short enough to be one (the top ten,
 * the record innings, each season's leader), and as a bar in each cell when it is longer.
 *
 * A statistic's heading re-ranks by it, and pressing it again turns the order round. That is the
 * query's metric and direction, not a sort of the rows on screen: a top ten sorted in place would
 * still be the top ten by something else, which is exactly the subtly wrong answer this app exists
 * to avoid. The box only hides rows; ranks are the ranks of the whole answer.
 */
function Ranked({ rows, q, act }: { rows: Row[]; q: Query; act?: Acts }) {
  const [find, setFind] = useState("");
  const { keys, shown: all, stats } = columnsOf(rows, q);
  const ranked = q.metric && all.includes(q.metric) ? q.metric : null;
  // What it is ranked by sits beside who is ranked, so a phone never scrolls to find it.
  const who = all.filter((c) => keys.includes(c) || c === "name");
  const shown = ranked ? [...who, ranked, ...all.filter((c) => !who.includes(c) && c !== ranked)] : all;
  // Level on the metric — and on its tie-break, so 6/12 and 6/14 are not level — is level in rank:
  // 1, 2, 2, 4. Season by season, each season ranks alone.
  const then = ranked && (METRICS[ranked as MetricId] as { then?: string }).then;
  const level = (a: Row, b: Row) =>
    (!q.bySeason || a.season === b.season) && a[ranked!] === b[ranked!] && (!then || a[then] === b[then]);
  const rank = (i: number) => {
    const from = q.bySeason ? rows.findIndex((r) => r.season === rows[i]!.season) : 0;
    return rows.findIndex((r, j) => j >= from && level(r, rows[i]!)) - from + 1;
  };
  // Who a row is, in the words a person uses: an innings list names its batter or bowler.
  const who0 = q.groupBy === "team_innings" ? "team"
    : q.groupBy === "player_innings" || q.groupBy === "player_season" ? (roleOf(q) === "bowling" ? "bowler" : "batter")
    : q.groupBy === "player_of_match" ? "player" : q.groupBy;
  // A team's column is whichever side the question was about; to a reader it is just the team.
  const head = (c: string) => words(c === "name" ? who0 ?? c : c === "batting_team" || c === "bowling_team" ? "team" : c);
  const num = (c: string) => typeof rows[0]![c] === "number" && !keys.includes(c);
  const peak = ranked ? Math.max(...rows.map((r) => numeric(r[ranked]))) : 0;
  const cls = (c: string) => `${num(c) ? "num" : ""}${c === ranked ? " sorted" : ""}`;
  const dir = ranked && (q.dir ?? naturalDir(ranked as MetricId));
  // Each season's single leader is first by definition, and a column of ones says nothing.
  const ranks = ranked && !(q.bySeason && q.limit === 1);
  // The chart names a row the way a person would: Gayle, then "v Pune Warriors · 2013" in small.
  const drawn = ranked && rows.length > 1 && rows.length <= DRAWN;
  const barLabel = (r: Row) => {
    const main = r.name != null ? show(r.name) : who.filter((c) => c !== "season" && c !== "opponent").map((c) => show(r[c] ?? "–")).join(" · ");
    // A long opponent gives way before the season does: "v Royal Challengers Ben… · 2015".
    const opp = r.opponent != null && `v ${show(r.opponent)}`;
    const when = !q.bySeason && r.season != null && show(r.season);
    return <>{q.bySeason && <span className="yr">{show(r.season!)}</span>}{main}{(opp || when) && (
      <small>{opp && <span className="opp" title={opp}>{opp}</span>}{when && <span className="when">{opp && "· "}{when}</span>}</small>
    )}</>;
  };
  const needle = find.trim().toLowerCase();
  const visible = rows.map((r, i) => ({ r, i }))
    .filter(({ r }) => !needle || who.some((c) => String(r[c] ?? "").toLowerCase().includes(needle)));
  return (
    <>
      {/* A spell reads as its figures, 6/12, and not as a count of wickets. */}
      {drawn && <Bars rows={rows} metric={ranked as MetricId} label={barLabel}
                      then={q.groupBy === "player_innings" && then ? then : undefined} />}
      {rows.length > FINDABLE && (
        <label className="find">
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} autoComplete="off"
                 placeholder={`find a ${head(who[0] ?? "row")}`} aria-label={`find a ${head(who[0] ?? "row")} in the table`} />
          {needle && <span>{visible.length} of {rows.length}</span>}
        </label>
      )}
      <div className="scroll">
        <table className={drawn ? "drawn" : undefined}>
          <thead>
            <tr>
              {ranks && <th className="num rank">#</th>}
              {shown.map((c) => (
                <th key={c} className={cls(c)}
                    aria-sort={c === ranked ? (dir === "asc" ? "ascending" : "descending") : undefined}>
                  {act && stats.includes(c as MetricId) ? (
                    <button className="sort" onClick={() => act.sort(c as MetricId)}
                            title={c === ranked ? "turn the order round" : `rank by ${words(c)}`}>
                      {head(c)}
                    </button>
                  ) : head(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map(({ r, i }) => (
              <tr key={i}>
                {ranks && <td className="num rank">{rank(i)}</td>}
                {shown.map((c) => (
                  <td key={c} className={cls(c)}>
                    {c === ranked && peak > 0 && !drawn && (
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
    </>
  );
}
