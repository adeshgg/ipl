# The database ships with the code and runs in the browser

Status: accepted (2026-09-19)

The IPL dataset is fixed, small, and public — it cannot change until the next season, it fits in
about 10MB of Parquet, and there is nothing in it to protect. Those three properties remove every
reason to put it behind a network. We ship three Parquet files as static assets and query them
with duckdb-wasm in the page. There is no server, no connection pool, no `DATABASE_URL`, no
Docker, and no cold start.

## Considered options

**A server database (Postgres, or DuckDB server-side).** The default, and the right answer for
almost any other project. Rejected because every property that makes a server necessary — data
too large to send, data that changes, data that must be kept private, concurrent writers — is
absent here, and paying for a server anyway buys a network round-trip per query.

**Parquet over HTTP range requests.** Considered and rejected as premature. Range requests earn
their keep on gigabytes. At 10MB a single `fetch` is simpler, and the browser caches it
permanently because the data is immutable.

## Consequences

**Query latency goes to a handful of milliseconds** (measured: 2ms typical, 19ms worst), which is
the real payoff. It is not "faster" —
it is a different category of UI. Every chip click and every keystroke can re-run the query, so
there are no spinners, no loading states, no debouncing, and no optimistic updates anywhere in the
app.

**First load costs roughly 9.4MB compressed** — 7.3MB of duckdb-wasm, 1.88MB of Parquet and
0.3MB of worker and app — and nothing works until it lands. The browser cache makes this a once-per-user cost, and the chips UI can
render while the engine loads behind it, but on a slow mobile connection the first visit is
genuinely slow. This is the price.

*Measured, step 1 (2026-09-20):* the estimate above was 13MB and the Parquet came in at 1.88MB,
not ~10MB — zstd over dictionary-encoded columns does far better on this data than assumed.
In a real browser: duckdb-wasm boots in 515ms and the three files fetch and register in 887ms, so
first load is ~1.4s of setup before the first answer. Latency held: 2–19ms per query over 295,732
rows, and the browser matched Node query-for-query (see NOTES.md).

*Corrected, step 3 (2026-09-20):* the "about 3MB of duckdb-wasm" above was wrong, and the first
production build is where it showed. `duckdb-eh.wasm` is 33MB raw and 7.3MB gzipped, so a first
visit transfers ~9.4MB, not ~5MB. Nothing about the decision changes — it is still one static
bundle, still 2-19ms a query, still no server — but the price paragraph above is the price, and
it is roughly twice what was written down. Only one of the two wasm bundles is fetched; the
browser picks `eh` or `mvp` and ignores the other.

**Memory lives in the tab.** Fine on a laptop; still unmeasured on a mid-range phone, which is
the one cost line step 1 did not close.

## What would reverse this

The dataset growing past roughly 50MB, or the app needing writes. Neither is on the roadmap: one
more IPL season adds about 5% more rows, and accounts and saved queries are explicitly out of
scope. If a write ever arrives, add Postgres for that one thing and leave the cricket data in
Parquet.
