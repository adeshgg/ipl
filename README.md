# Fan DRS

**Take a review on any IPL argument.** Type the argument in plain English, like *Kohli or Rohit?*,
*Bumrah at the death*, or *MI against CSK*, and get the verdict from every ball bowled in the IPL
since 2008.

**[fan-drs.adeshgg.in](https://fan-drs.adeshgg.in/)**

![Fan DRS answering "Kohli vs Bumrah"](docs/screenshot.png)

## What it does

You type a question. Fan DRS turns it into a row of **chips**: batter Virat Kohli, bowler Jasprit
Bumrah, overs 16 to 20, and so on. You can read the chips, fix the ones that are wrong, or build
the question from chips alone. Then it shows the answer as a stat line, a comparison, a
season-by-season chart or a ranked table, depending on what came back.

Some questions it answers:

- Kohli vs Rohit strike rate over the seasons
- Dhoni vs Pollard vs Russell strike rate at the death
- Most sixes in a season
- Sanju Samson for CSK vs for RR
- SKY against spin and pace
- CSK vs MI head to head

Nicknames work too: *thala*, *hitman*, *sky*, *jaddu*, *abd*. There are more in
[docs/questions-to-try.md](docs/questions-to-try.md), grouped by the kind of answer.

It covers 1,243 IPL matches, 2008 to the 2026 final: about 296,000 balls.

## What it won't do

It answers from IPL ball-by-ball records and nothing else, so it can't tell you:

- auction prices, salaries or predictions
- anything outside the IPL (internationals, domestic cricket, other leagues)
- partnerships, streaks or milestones (not built yet)
- who captained a match

When a question needs something it doesn't have, it says so instead of guessing. A number that
looks right but answers a different question is the one mistake this project is built to avoid.

## How it works

1. **The data is a few files, not a server.** A script turns [Cricsheet](https://cricsheet.org)'s
   ball-by-ball JSON into three Parquet files (about 1.9MB in total). They ship with the site.
2. **The database runs in your browser.** [DuckDB](https://duckdb.org) compiled to WebAssembly
   loads those files once, on your first visit (about 9MB with the database itself). After that
   every answer takes a few milliseconds, and no question you ask through the chips ever leaves
   your device.
3. **A model reads the question, but never writes the query.** Names, seasons and overs are picked
   out by plain code. A small classifier ([classifier.dev](https://classifier.dev)) answers a fixed
   set of multiple-choice questions about the rest: who is batting, what to rank by, and so on. The
   answers fill the same chips you could have clicked. Fan DRS then builds the SQL from the chips
   with one template. The model never sees the database or writes SQL. That keeps the answers
   checkable: if the chips are right, the number is right.
4. **The shape of the answer picks the chart.** One row is a stat line. Rows by season are a chart.
   Two or three players are a side-by-side. Anything else is a ranked table.

The typed question is the only thing sent anywhere, to classifier.dev, so it can be read. Delete
the text box and the app still answers everything through the chips.

The reasons behind these choices, and what would change them, are written up in:

- [NOTES.md](NOTES.md): every design decision, and what each build step measured
- [CONTEXT.md](CONTEXT.md): the cricket and data terms, including the ones that are easy to get
  wrong (what counts as a bowler's wicket, why a run out isn't one)
- [docs/adr/](docs/adr/): why there's no server, and why there's no LLM writing SQL
- [docs/walkthrough/](docs/walkthrough/): how a question becomes an answer, as ten Excalidraw
  diagrams

## Run it locally

You need Node 22 and [pnpm](https://pnpm.io) 10.

```bash
git clone https://github.com/adeshgg/ipl.git
cd ipl
pnpm install
pnpm dev
```

Open the URL it prints. The Parquet files are in the repo, so this is all you need.

## Checks

There's no unit-test framework. Each piece of logic has one script that fails if it breaks:

| Command | What it checks |
|---|---|
| `pnpm typecheck` | TypeScript |
| `pnpm corpus` | 117 labelled questions, five of which must be declined: every part of the vocabulary is used by one, and the name and season parser reads each one as labelled |
| `pnpm sql` | the same questions, compiled to SQL and run against the Parquet files, with known answers checked |
| `pnpm smoke` | the built site in headless Chrome: each kind of answer, typed and clicked, gives the same number as Node |
| `pnpm eval` | the answerable questions through the real classifier: how many it reads exactly. Needs the network |

CI runs the first four on every push and pull request.

## Rebuild the data

You only need this to update the data after a new season.

1. Download [`ipl_json.zip`](https://cricsheet.org/downloads/ipl_json.zip) from Cricsheet and
   unzip it into `data/raw/ipl_json/`.
2. Run `pnpm etl`. It rewrites `public/data/*.parquet`, then checks its own totals (matches,
   balls, wickets, Kohli's runs and more) and fails if any are off. When a new season lands,
   update those expected totals in `src/etl.ts` against a source you trust.

Player details that Cricsheet doesn't have (batting hand, bowling style, nationality) come from
`data/enrichment/person_enrichment.csv`. Most of it was read from Wikidata. A few players were
filled in by hand, and the `source` column says which. A new player with no row there can still
be searched for, but won't match filters like *left-arm spin* until you add one.

## Contributing

The most useful thing you can send is a question it got wrong. Use **Not what you asked? Tell
us** under any answer, or open an issue with the question, what it showed and what you expected.

For code:

- Read [CLAUDE.md](CLAUDE.md) first. It's the working agreement for people and coding agents alike:
  short diffs, no new dependencies without a reason, and a few decisions that are settled on
  purpose.
- `pnpm typecheck`, `pnpm corpus`, `pnpm sql` and `pnpm smoke` must pass.
- A new kind of question starts as a labelled case in `src/cases.ts`. Vocabulary that no question
  needs doesn't go in.

## Credits

- Ball-by-ball data: [Cricsheet](https://cricsheet.org), under the
  [Open Data Commons Attribution License](https://opendatacommons.org/licenses/by/1-0/). The files
  in `public/data/` are derived from it and are shared under the same terms.
- Player attributes: [Wikidata](https://www.wikidata.org) (CC0), plus a few hand-filled rows.
- In-browser database: [DuckDB-Wasm](https://github.com/duckdb/duckdb-wasm).
- Question reading: [classifier.dev](https://classifier.dev).

Fan DRS is a fan project. It is not affiliated with the IPL, the BCCI, any franchise or
ESPNcricinfo.

## License

The code is [MIT](LICENSE). The data keeps Cricsheet's license, above.
