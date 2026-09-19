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

**Query latency goes to single-digit milliseconds**, which is the real payoff. It is not "faster" —
it is a different category of UI. Every chip click and every keystroke can re-run the query, so
there are no spinners, no loading states, no debouncing, and no optimistic updates anywhere in the
app.

**First load costs roughly 13MB** — about 3MB of duckdb-wasm plus the Parquet — and nothing works
until it lands. The browser cache makes this a once-per-user cost, and the chips UI can render
while the engine loads behind it, but on a slow mobile connection the first visit is genuinely
slow. This is the price, and it is the thing to measure before building anything else.

**Memory lives in the tab.** Fine on a laptop; measure it on a mid-range phone rather than
assuming.

## What would reverse this

The dataset growing past roughly 50MB, or the app needing writes. Neither is on the roadmap: one
more IPL season adds about 5% more rows, and accounts and saved queries are explicitly out of
scope. If a write ever arrives, add Postgres for that one thing and leave the cricket data in
Parquet.
