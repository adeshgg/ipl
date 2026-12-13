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
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
  FILTER_FIELDS, FILTER_UI, GROUP_BY, METRICS, grainOf, naturalDir,
  type FilterField, type FilterUi, type GroupBy, type MetricId, type Query,
} from "./query";
import { compile, qualifierFor, roleOf, settle } from "./sql";
import { boot, type Db, type Row } from "./db";
import { PEOPLE_SQL, classify, peopleFrom, type Classified, type Note, type People } from "./classify";
import { OPTION_SQL, fromSearch, optionsFrom, toSearch, type Option, type Options, type Scalar } from "./link";
import { Answer, comparable, show, verdict, words, type Acts, type Namer } from "./views";

const METRIC_IDS = Object.keys(METRICS) as MetricId[];

// ── the query object, in the URL ──────────────────────────────────────────────────────────────
const EMPTY: Query = { filters: {}, groupBy: null, metric: null };
const isEmpty = (q: Query) => !q.metric && !q.groupBy && !q.bySeason && Object.keys(q.filters).length === 0;

/**
 * The address is `?batter=virat-kohli&phase=death` (link.ts), which needs the lists of names, so
 * it is read once they have loaded. Links shared before that were JSON in the hash, and those
 * still open: the first write after reading one replaces it with the short form.
 *
 * A link can be hand-edited, so nothing in it is trusted: a name the vocabulary does not have, or
 * a chip holding the wrong kind of value, declines out loud instead of reaching the render.
 */
const readUrl = (names: Options): { q: Query; bad?: string } => {
  if (location.hash.length < 2) return fromSearch(location.search, names);
  try {
    const raw = JSON.parse(decodeURIComponent(location.hash.slice(1))) as Query;
    const q: Query = { ...EMPTY, ...raw, filters: { ...raw.filters } };
    // Links written before season became `bySeason` still open on the same answer.
    if ((q.groupBy as string) === "season") Object.assign(q, { groupBy: null, bySeason: true });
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
const writeUrl = (q: Query, names: Options) =>
  history.replaceState(null, "", location.pathname + toSearch(q, names));

// ── the options a chip can offer ──────────────────────────────────────────────────────────────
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

/**
 * Answer and skeleton trade places by crossfade: in a touch slower than out, so the new thing is
 * never on screen under the old one for long. Opacity only, since a swap is not a gesture.
 */
const CROSSFADE = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.18, ease: [0.23, 1, 0.32, 1] } },
  exit: { opacity: 0, transition: { duration: 0.12 } },
} as const;

/** Nineteen seasons of bars, none of them a number. Borders and spacing are the stat grid's own (ui.css). */
const SKETCH = [35, 60, 45, 80, 55, 70, 40, 90, 65, 50, 75, 45, 85, 60, 35, 70, 55, 80, 50];

/** Holds the answer's place while a question is worked out, shaped like any answer, saying nothing. */
function Skeleton() {
  return (
    <motion.div className="sk" aria-hidden {...CROSSFADE}>
      <p className="sk-meta"><i /></p>
      <h2><i /></h2>
      <dl>
        {[0, 1, 2, 3, 4, 5, 6].map((n) => (
          <div key={n} className={n === 0 ? "lead" : ""}><dt><i /></dt><dd><i /></dd></div>
        ))}
      </dl>
      <div className="sk-bars">{SKETCH.map((h, n) => <i key={n} style={{ height: `${h}%` }} />)}</div>
    </motion.div>
  );
}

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
          <Combo name={name} options={left} onPick={(v) => onChange([...chosen, v])} />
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

/**
 * Typeahead over 964 people. It was a native <datalist>, whose look belongs to the browser: Chrome
 * drew its highlighted suggestion over the placeholder, so "rohi" and "add batter" sat on top of
 * each other. This is the ARIA combobox pattern — arrows move, Enter takes, Escape closes — and it
 * matches either spelling of a name anywhere in it, a name that starts with what was typed first.
 */
function Combo({ name, options, onPick }: { name: string; options: Option[]; onPick: (v: Scalar) => void }) {
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const id = useId();
  const needle = text.trim().toLowerCase();
  const starts = (o: Option) => (o.search ?? o.label).toLowerCase().split(/[\s(]+/).some((w) => w.startsWith(needle));
  const hits = needle
    ? options.filter((o) => (o.search ?? o.label).toLowerCase().includes(needle))
        .sort((a, b) => Number(starts(b)) - Number(starts(a))).slice(0, 8)
    : [];
  const shown = open && hits.length > 0;
  const take = (o: Option) => { onPick(o.value); setText(""); setAt(0); };
  return (
    <span className="combo">
      <input role="combobox" aria-expanded={shown} aria-controls={id} aria-autocomplete="list"
             aria-activedescendant={shown ? `${id}-${at}` : undefined}
             value={text} placeholder={`add ${name}`} aria-label={`add ${name}`} autoComplete="off" spellCheck={false}
             onChange={(e) => { setText(e.target.value); setAt(0); setOpen(true); }}
             onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
             onKeyDown={(e) => {
               if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                 e.preventDefault();
                 setOpen(true);
                 setAt((i) => (hits.length ? (i + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length : 0));
               } else if (e.key === "Enter" && shown) {
                 e.preventDefault();
                 take(hits[at]!);
               } else if (e.key === "Escape") {
                 if (shown) e.stopPropagation();
                 setOpen(false);
               }
             }} />
      {shown && (
        <ul className="options" role="listbox" id={id} aria-label={`${name}s`}>
          {hits.map((o, i) => (
            // mousedown, not click: the input's blur would close the list before a click landed.
            <li key={String(o.value)} id={`${id}-${i}`} role="option" aria-selected={i === at}
                onMouseDown={(e) => { e.preventDefault(); take(o); }} onMouseMove={() => setAt(i)}>
              {o.label}
              {o.search && o.search !== o.label && <span>{o.search.slice(o.label.length).trim().replace(/^\(|\)$/g, "")}</span>}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}

/**
 * The one way to say an answer is wrong or a question is missing. Decided with the owner: no
 * accounts, no server, no public board — a Google Form they own, posted to from the browser, so the
 * question and the query that answered it land in a sheet they can sort. The form's response page
 * sends no CORS headers, so the post is `no-cors` and its outcome cannot be read: "sent" means the
 * browser sent it. One per question per browser, remembered, so nobody reports the same answer twice.
 *
 * ponytail: the endpoint is public, so anyone can post junk to it — which lands only in the owner's
 * own sheet. The day that matters, the upgrade is a Turnstile token checked by one serverless
 * function, and nothing else here moves.
 *
 * FEEDBACK_FORM is the form's "Get pre-filled link", with the three answers filled in as QUESTION,
 * QUERY and NOTE. Empty, the button does not render.
 */
const FEEDBACK_FORM =
  "https://docs.google.com/forms/d/e/1FAIpQLSfeH4Dwbi4NczvIhpk88n8ZC4eucv2EewOZ_KlPtIksX6rggg/viewform?usp=pp_url&entry.1422550980=QUESTION&entry.201667762=QUERY&entry.2083760941=NOTE";

const feedbackFields = (() => {
  if (!FEEDBACK_FORM) return null;
  const url = new URL(FEEDBACK_FORM);
  const field = (v: string) => [...url.searchParams].find(([, x]) => x === v)?.[0];
  return { action: url.origin + url.pathname.replace(/\/viewform$/, "/formResponse"),
           question: field("QUESTION"), query: field("QUERY"), note: field("NOTE") };
})();

function Report({ question, q }: { question: string; q: Query | null }) {
  const key = `reported:${question}|${JSON.stringify(q)}`;
  const seen = () => { try { return localStorage.getItem(key) !== null; } catch { return false; } };
  const [state, setState] = useState<"idle" | "open" | "sent">(seen() ? "sent" : "idle");
  const [note, setNote] = useState("");
  useEffect(() => setState(seen() ? "sent" : "idle"), [key]);
  if (!feedbackFields) return null;
  const f = feedbackFields;
  const send = () => {
    const body = new URLSearchParams();
    if (f.question) body.set(f.question, question || "(built with chips)");
    if (f.query) body.set(f.query, q ? location.href : "(nothing ran)");
    if (f.note) body.set(f.note, note.trim());
    void fetch(f.action, { method: "POST", mode: "no-cors", body }).catch(() => {});
    try { localStorage.setItem(key, "1"); } catch { /* private mode: once this visit */ }
    setState("sent");
  };
  if (state === "sent") return <p className="report" role="status">Thank you for telling us. We’ll look into it.</p>;
  if (state === "idle") return (
    <p className="report"><button onClick={() => setState("open")}>Not what you asked? Tell us</button></p>
  );
  return (
    <form className="report open" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <input autoFocus value={note} onChange={(e) => setNote(e.target.value)} maxLength={300}
             placeholder="What were you after? (optional)" aria-label="what you were after" />
      <button type="submit">send</button>
      <button type="button" className="quiet" onClick={() => setState("idle")}>cancel</button>
    </form>
  );
}

/**
 * What leaves the page: a link, and a line to go with it. The link is the URL, because the query
 * lives in the address (decision 7, link.ts). The line is `verdict`, where every number is a cell of the rows,
 * and when the answer has no good sentence (a chart, a filter it cannot word) it says what was
 * typed, and failing that says nothing about the numbers at all. X counts a link as 23 characters,
 * so 200 leaves the line room.
 */
const shareLine = (rows: Row[], q: Query, typed: string | undefined, name: Namer) => {
  const said = verdict(rows, q, name);
  const line = said ? `${said} Reviewed on Fan DRS`
    : typed?.trim() ? `Fan DRS took a review on “${typed.trim()}”.` : "";
  return line && line.length <= 200 ? line : "An IPL argument, reviewed ball by ball on Fan DRS.";
};

const SWAP = { duration: 0.16, ease: [0.23, 1, 0.32, 1] } as const;

/**
 * The answer as a picture, so a post carries the chart and not only a link. X's post link cannot
 * attach an image, and a static site cannot draw a link preview per question (ADR 0001), so the
 * picture travels as a file in the share sheet, or on the clipboard for X's composer.
 *
 * It is the answer's own markup with the page's own stylesheet, laid out at one width in a hidden
 * frame (so a phone's media queries do not apply) and drawn through an SVG <foreignObject> into a
 * canvas. The fonts are system fonts, so there is nothing to fetch but the mark. Animations are
 * switched off, or the picture would be each one's first frame. Lists keep their first ten rows.
 * ponytail: a browser that will not draw foreignObject into a canvas gets null and shares the link
 * alone, as before; a picture library would be the upgrade if one turns out to matter.
 */
const PICTURE_WIDTH = 880;
const CAN_COPY_PICTURE = typeof ClipboardItem !== "undefined" && Boolean(navigator.clipboard?.write);
const PASTE = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘V" : "Ctrl+V";
let mark: Promise<string> | undefined;
async function picture(answer: Element): Promise<Blob | null> {
  mark ??= fetch("/logo.png").then((r) => r.blob()).then((b) => new Promise((done) => {
    const read = new FileReader();
    read.onload = () => done(String(read.result));
    read.readAsDataURL(b);
  }));
  const css = [...document.styleSheets].flatMap((s) => [...s.cssRules].map((r) => r.cssText)).join("\n")
    + "\n*, *::before, *::after { animation: none !important; transition: none !important; }";
  const frame = document.createElement("iframe");
  frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${PICTURE_WIDTH}px;height:4000px;border:0`;
  frame.setAttribute("aria-hidden", "true");
  document.body.append(frame);
  try {
    const doc = frame.contentDocument!;
    // A blank frame is in quirks mode, where a table's rows are shorter than the picture draws them.
    doc.write("<!doctype html>");
    doc.close();
    doc.documentElement.dataset.theme = themeNow();
    const style = doc.createElement("style");
    style.textContent = css;
    doc.head.append(style);
    const card = doc.createElement("div");
    card.className = "picture";
    const head = doc.createElement("p");
    head.className = "picture-head";
    const img = Object.assign(doc.createElement("img"), { src: await mark, width: 28, height: 28, alt: "" });
    head.append(img, "Fan DRS", Object.assign(doc.createElement("span"), { textContent: location.host }));
    const body = doc.importNode(answer, true) as Element;
    body.querySelectorAll(".find, .picker, .numbers, .hbars li:nth-child(n+11), tbody tr:nth-child(n+11)")
      .forEach((e) => e.remove());
    // ODC-BY asks for attribution wherever the data is used in public, and a posted picture is.
    const foot = Object.assign(doc.createElement("p"), { className: "picture-foot", textContent: "Ball-by-ball data from Cricsheet (ODC-BY)" });
    card.append(head, body, foot);
    doc.body.append(card);
    const w = PICTURE_WIDTH, h = Math.ceil(card.getBoundingClientRect().height);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" data-theme="${themeNow()}">`
      + `<style><![CDATA[${css}]]></style><foreignObject width="100%" height="100%">`
      + new XMLSerializer().serializeToString(card) + "</foreignObject></svg>";
    const image = new Image();
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: w * 2, height: h * 2 });
    const g = canvas.getContext("2d")!;
    g.scale(2, 2);
    g.drawImage(image, 0, 0, w, h);
    return await new Promise((done) => canvas.toBlob(done, "image/png"));
  } catch {
    return null;
  } finally {
    frame.remove();
  }
}

/**
 * Share where there is a share sheet (a phone), and copy the link where there is not. "Link copied"
 * takes the label's place for two seconds: the button has a fixed minimum width, so the swap moves
 * nothing, and it is opacity and a few pixels, which reduced motion keeps as opacity.
 * Posting on X is a plain link in a new tab: nothing is sent until the person presses Post there.
 */
function Share({ line }: { line: string }) {
  const [note, setNote] = useState<"Link copied" | "Couldn’t copy" | null>(null);
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  const row = useRef<HTMLDivElement>(null);
  // Drawn ahead of the press, because Safari only opens a share sheet straight from a tap, and
  // redrawn once the answer stops changing (a radar settling, the seasons arriving, a re-sort).
  const pic = useRef<Promise<Blob | null>>(Promise.resolve(null));
  useEffect(() => {
    const area = row.current?.parentElement;
    if (!area) return;
    // A press while a picture is due waits for that picture, never for the one before it.
    let wait = 0, done: ((b: Blob | null) => void) | null = null;
    const draw = () => {
      clearTimeout(wait);
      if (!done) pic.current = new Promise((r) => { done = r; });
      wait = window.setTimeout(() => {
        const answer = area.querySelector(".answer"), finish = done!;
        done = null;
        void (answer ? picture(answer) : Promise.resolve(null)).then(finish);
      }, 400);
    };
    const watch = new MutationObserver((ms) => ms.some((m) => !row.current?.contains(m.target)) && draw());
    watch.observe(area, { subtree: true, childList: true, attributes: true, characterData: true });
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    draw();
    return () => { watch.disconnect(); clearTimeout(wait); clearTimeout(timer.current); done?.(null); };
  }, []);
  const url = location.href;
  const say = (n: typeof note) => {
    setNote(n);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNote(null), 2000);
  };
  const share = async () => {
    if (navigator.share) {
      const blob = await pic.current;
      const files = blob ? [new File([blob], "fan-drs.png", { type: "image/png" })] : [];
      // With a file, some apps keep the text and drop the url, so the link rides in the text.
      const data = files.length && navigator.canShare?.({ files }) ? { files, text: `${line} ${url}` }
        : { title: "Fan DRS", text: line, url };
      // Closing the sheet rejects with AbortError, which is a choice and not an error.
      return void (await navigator.share(data).catch(() => {}));
    }
    say((await navigator.clipboard?.writeText(url).then(() => true, () => false)) ? "Link copied" : "Couldn’t copy");
  };
  // X's composer takes no image from a link, so the picture goes on the clipboard to paste in.
  // Written in the click itself (a promise of the blob), since the page loses focus to X's tab.
  const copyPicture = () => {
    if (!CAN_COPY_PICTURE) return;
    const blob = pic.current.then((b) => b ?? Promise.reject(new Error("no picture")));
    navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(() => setCopied(true), () => {});
  };
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(line)}&url=${encodeURIComponent(url)}`;
  return (
    <div className="share" ref={row}>
      <button className="act" onClick={share} aria-label="Share this verdict">
        <AnimatePresence mode="wait" initial={false}>
          <motion.span key={note ?? "share"} aria-hidden className="swap" transition={SWAP}
                       initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
            <svg viewBox="0 0 16 16">
              {note === "Link copied" ? <path d="m3 8.5 3.5 3.5L13 4.5" />
                : note ? <path d="M4 4l8 8M12 4l-8 8" />
                : <path d="M8 10V2M5 4.5 8 1.5l3 3M4.5 6.5h-1A1.5 1.5 0 0 0 2 8v5.5A1.5 1.5 0 0 0 3.5 15h9a1.5 1.5 0 0 0 1.5-1.5V8a1.5 1.5 0 0 0-1.5-1.5h-1" />}
            </svg>
            {note ?? "Share"}
          </motion.span>
        </AnimatePresence>
        <span className="sr" role="status">{note ?? ""}</span>
      </button>
      <a className="act" href={intent} target="_blank" rel="noopener noreferrer" onClick={copyPicture}>
        Post on X
        <svg viewBox="0 0 16 16" aria-hidden><path d="M5 11 11 5M6 4.5h5.5V10" /></svg>
      </a>
      {/* What X cannot show: the picture is waiting on the clipboard. Said before the press, since X
          opens in another tab, and kept after it until the next answer. */}
      {CAN_COPY_PICTURE && (
        <p className="paste" aria-live="polite">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={String(copied)} transition={SWAP} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              {copied ? <>Picture copied. Press <kbd>{PASTE}</kbd> in X to add it.</>
                : <>Post on X copies a picture of this answer. Paste it into your post with <kbd>{PASTE}</kbd>.</>}
            </motion.span>
          </AnimatePresence>
        </p>
      )}
    </div>
  );
}

// ponytail: read once at load, so rotating a phone keeps the placeholder it opened with. A long one is cut off on a phone.
const narrow = matchMedia("(max-width: 40rem)");

// ── the theme ─────────────────────────────────────────────────────────────────────────────────
type Theme = "light" | "dark";
const themeNow = (): Theme => (document.documentElement.dataset.theme as Theme | undefined) ?? "light";

/**
 * Light until pressed, then remembers. The colours are all `light-dark()` in ui.css,
 * so a theme is one attribute on <html>, which index.html also sets before first paint. The swap
 * is a view transition — a crossfade where it exists, an instant change where it does not.
 */
function ThemeToggle() {
  const [theme, setTheme] = useState(themeNow);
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

/**
 * Where to start: twelve fan arguments, at least one of every kind of answer (docs/questions-to-try.md
 * has them grouped) — a head-to-head, a comparison, a season chart, a ranked list, a split, a season
 * record, a rivalry — chosen for the players fans argue about and the answers that draw the most. Each is the object its own
 * words classify to, built through `settle` so its defaults are the chips a typed question gets.
 * Ids as in cases.ts. The smoke test clicks the second and third; keep them where they are.
 */
const KOHLI = "ba607b88", ROHIT = "740742ef", BUMRAH = "462411b3";
const EXAMPLES: { text: string; view: string; q: Query }[] = [
  { text: "Kohli vs Bumrah", view: "head to head",
    q: { filters: { batter: [KOHLI], bowler: [BUMRAH] }, groupBy: null, metric: null } },
  { text: "Kohli vs Rohit strike rate over the seasons", view: "season by season",
    q: { filters: { batter: [KOHLI, ROHIT] }, groupBy: "batter", metric: "strike_rate", bySeason: true } },
  { text: "Best bowlers against Kohli", view: "matchup",
    q: settle({ filters: { batter: [KOHLI] }, groupBy: "bowler", metric: null }) },
  { text: "Most sixes in a season", view: "season records",
    q: settle({ filters: {}, groupBy: "player_season", metric: "sixes" }) },
  { text: "Dhoni vs Pollard vs Russell strike rate at the death", view: "best finisher",
    q: { filters: { phase: "death", batter: ["4a8a2e3b", "a757b0d8", "bbd41817"] }, groupBy: "batter", metric: "strike_rate" } },
  { text: "Kohli in the powerplay vs the death", view: "phases",
    q: { filters: { batter: [KOHLI] }, groupBy: "phase", metric: null } },
  { text: "Bumrah economy by season", view: "Bumrah's 2026",
    q: { filters: { bowler: [BUMRAH] }, groupBy: null, metric: "economy", bySeason: true } },
  { text: "Gill vs Jaiswal vs Abhishek Sharma in the powerplay", view: "the next openers",
    q: { filters: { phase: "powerplay", batter: ["b4b99816", "6c19c6e5", "f29185a1"] }, groupBy: "batter", metric: null } },
  { text: "SKY against spin and pace", view: "can SKY play spin?",
    q: { filters: { batter: ["271f83cd"] }, groupBy: "bowler_kind", metric: null } },
  { text: "Best death-over economy, min 500 balls", view: "death bowling",
    q: settle({ filters: { phase: "death" }, groupBy: "bowler", metric: "economy", having: { metric: "balls_bowled", min: 500 } }) },
  { text: "Rinku Singh in the 20th over", view: "the last over",
    q: { filters: { over: [20, 20], batter: ["0a509d6b"] }, groupBy: null, metric: null } },
  { text: "CSK vs MI head to head", view: "rivalry",
    q: { filters: { team: ["Chennai Super Kings"], opponent: ["Mumbai Indians"] }, groupBy: null, metric: null } },
];

/** What the text box says beside an answer, or instead of one, with the other readings it offers. */
function Said({ note, kind, set }: { note: Note; kind: string; set: (q: Query) => void }) {
  return (
    <p className={kind} role="status">
      {note.text}{" "}
      {note.tries?.map((t) => <span key={t.label}><button onClick={() => set(t.query)}>{t.label}</button>{" "}</span>)}
    </p>
  );
}

/** What one row of the answer means, said beside the row count. */
const meansOf = (q: Query) =>
  q.groupBy ? `one row per ${words(q.groupBy)}${q.bySeason ? " per season" : ""}`
  : q.bySeason ? "one row per season" : "one row: everything that matched, added together";

/** What the text box has to say about the question it last read. Any chip edit makes it stale. */
type Asked = { reading: true; text: string } | ({ reading: false; text: string; taken: string[] } & Classified);

export function App() {
  const [q, setQ] = useState<Query>(EMPTY);
  const [broken, setBroken] = useState<string>();
  const [db, setDb] = useState<Db | null>(null);
  const [status, setStatus] = useState(BOOT[0]!);
  /** How much of the database has arrived, 0 to 1. Real bytes, so the bar never runs ahead. */
  const [loaded, setLoaded] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [data, setData] = useState<Options>({});
  /** Carries the query it answered: rows are read against that one, never the one being typed. */
  const [result, setResult] = useState<{ q: Query; rows?: Row[]; trend?: Row[]; total?: Row[]; error?: string } | null>(null);
  const [people, setPeople] = useState<People>({});
  const [asked, setAsked] = useState<Asked | null>(null);
  /** A question typed while the data is still arriving runs the moment it lands. */
  const [pending, setPending] = useState<string | null>(null);
  const askBox = useRef<HTMLInputElement>(null);
  const addMenu = useRef<HTMLSelectElement>(null);
  /** The chip just added from the menu, so the keyboard lands inside it. */
  const fresh = useRef<string | null>(null);

  useEffect(() => {
    const onPop = () => { const u = readUrl(data); setQ(u.q); setBroken(u.bad); };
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
  }, [data]);

  useEffect(() => {
    (booting ??= boot(setStatus, setLoaded))
      .then(async (ready) => {
        setStatus(BOOT[2]!);
        const options = optionsFrom(await ready.query(OPTION_SQL));
        setData(options);
        setPeople(peopleFrom(await ready.query(PEOPLE_SQL)));
        // The address names people, so it can only be read now; the question runs when `db` is set.
        const link = readUrl(options);
        setQ(link.q);
        setBroken(link.bad);
        if (!link.bad) writeUrl(link.q, options);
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
        // The other half of the same question, when the answer has room for it: one row or a
        // comparison draws its seasons, and a season chart sums them. A few milliseconds each, and
        // a second answer that fails costs only itself.
        const also = async (x: Query) => db.query(compile(x)).catch(() => undefined);
        const trend = !q.bySeason && rows.length > 0 && comparable(rows, q)
          ? await also({ ...q, bySeason: true }) : undefined;
        const total = q.bySeason && q.limit == null ? await also({ ...q, bySeason: undefined }) : undefined;
        if (live) setResult({ q, rows, trend, total });
      } catch (e) {
        if (live) setResult({ q, error: (e as Error).message });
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
  const set = (next: Query) => { writeUrl(next, data); setQ(next); setAsked(null); setBroken(undefined); };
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
    writeUrl(next, data);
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
  /** A reshaped question gets what a ranked list cannot do without, as chips. See `settle`. */
  const reshape = (p: Partial<Query>) => set(settle({ ...q, ...p }));
  const setFilter = (f: FilterField, v: unknown) => {
    const filters = { ...q.filters, [f]: v };
    // A second player is someone to compare, not to add to the first: each gets a row, a line.
    // Removing the "one row per" chip pools them, and the hint below says so.
    const split = (f === "batter" || f === "bowler" || f === "fielder") && !q.groupBy && Array.isArray(v) && v.length === 2 &&
      ((q.filters[f] as unknown[] | undefined)?.length ?? 0) < 2;
    if (split) return reshape({ filters, groupBy: f });
    patch({ filters });
  };
  // A removed chip takes the focus with it, so the keyboard goes back to the menu that adds one.
  const removing = (drop: () => void) => () => { drop(); requestAnimationFrame(() => addMenu.current?.focus()); };
  const dropFilter = (f: FilterField) => {
    const { [f]: _gone, ...rest } = q.filters;
    patch({ filters: rest });
  };
  /** A metric at another grain takes its qualifier with it; corpus.ts calls that mismatch a bug. */
  const setMetric = (m: MetricId | null) => {
    const next: Query = { ...q, metric: m, dir: null };
    if (!m || (next.having && METRICS[next.having.metric].grain !== grainOf(next))) next.having = null;
    set(settle(next));
  };
  /** A table heading re-ranks, and pressing the ranked one turns it round. */
  const act: Acts = {
    metric: setMetric,
    sort: (m) => {
      if (q.metric !== m) return setMetric(m);
      const flipped = (q.dir ?? naturalDir(m)) === "asc" ? "desc" : "asc";
      patch({ dir: flipped === naturalDir(m) ? null : flipped });
    },
  };
  /** Season by season, a leaderboard's top ten becomes each season's leader, and back. */
  const setBySeason = (on: boolean) =>
    patch({ bySeason: on || undefined, limit: q.limit === (on ? 10 : 1) ? (on ? 1 : 10) : q.limit });

  // What the answer is about comes first — the statistic and the shape — and then what narrows it.
  const unset = [
    ...(q.metric ? [] : ["metric"]),
    ...(q.groupBy ? [] : ["groupBy"]),
    ...(q.bySeason ? [] : ["season by season"]),
    ...(q.metric && !q.dir ? ["dir"] : []),
    ...(q.metric && !q.having ? ["at least"] : []),
    ...(q.groupBy && q.limit == null ? ["top"] : []),
    ...FILTER_FIELDS.filter((f) => q.filters[f] === undefined),
  ];
  const MENU: Record<string, string> = { metric: "stat", groupBy: "one row per" };
  const add = (what: string) => {
    fresh.current = what;
    if (what === "groupBy") return reshape({ groupBy: "batter" });
    if (what === "season by season") return setBySeason(true);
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
    .find(({ spec, v }) => spec.splitBy && Array.isArray(v) && v.length > 1 &&
      (spec.splitBy === "season" ? !q.bySeason : q.groupBy !== spec.splitBy));

  const read = asked && !asked.reading ? asked : null;
  /** A person's full name, from the same options the chips offer. Everyone can be a fielder or a player of the match. */
  const name: Namer = (field, id) => data[field as FilterField]?.find((o) => o.value === id)?.label;
  const busy = Boolean(asked?.reading) || pending != null;

  // The answer on screen is stale while the text box is reading, and while a query is still out
  // for the question the chips now hold — a chip edit, a link, back, a typed question that has
  // been read. `result.q` is the question the rows answer; an empty question has no result.
  const waiting = Boolean(db) && (Boolean(asked?.reading) || (isEmpty(q) ? result != null : result?.q !== q));
  // A chip edit answers in milliseconds and must not flash; only a wait people can feel gets the
  // skeleton. Until then the old answer stays, because nothing is yet in its place.
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setLate(true), 150);
    return () => { clearTimeout(t); setLate(false); };
  }, [waiting]);
  const hold = waiting && late;

  return (
    <MotionConfig reducedMotion="user">
    {/* The page is a drawing sheet: two rails bound the column, and one rule under the masthead.
        The question and its answer are one sheet, so nothing cuts between them. All of it is
        borders in ui.css — nothing here draws a line. */}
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
          }}><img className="mark" src="/logo.png" alt="" width={32} height={32} />Fan DRS</a>
          <span className="meta"><span className="years">IPL 2008–2026</span><a className="gh" href="https://github.com/adeshgg/ipl" target="_blank" rel="noopener" aria-label="source code on GitHub" title="source on GitHub"><svg viewBox="0 0 16 16" aria-hidden><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" /></svg></a><ThemeToggle /></span>
        </div>
      </header>

      <main className="sheet">
        <div className="col">
          <h1 id="ask-title">Every IPL ball since 2008. <span>Take a review.</span></h1>
          <p className="lede">
            Type the argument in plain English: Kohli or Rohit, Bumrah at the death, MI against CSK.
            It becomes a row of chips you can read and correct, and the verdict is worked out on your
            device from the ball-by-ball record.
          </p>

          <form className="ask" onSubmit={(e) => {
            e.preventDefault();
            void ask(new FormData(e.currentTarget).get("q") as string);
          }}>
            <label className="field">
              <span className="tag">Ask</span>
              <input ref={askBox} name="q" type="search" autoFocus autoComplete="off" aria-label="ask a question"
                     aria-keyshortcuts="/" placeholder={narrow.matches ? "Kohli vs Bumrah" : "Kohli against left-arm pace at the death"} />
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
            {!db ? <span className="waiting">{failed ? "unavailable" : `${status}…`}</span> : (
              <div className="builder" aria-label="the question" role="group">
                <AnimatePresence initial={false}>
                  {/* The statistic leads, because it is what the answer is about. A ranked list is
                      "ranked by" it; anything else simply shows it. */}
                  {q.metric && (
                    <Chip key="metric" id="metric" name={q.limit != null ? "ranked by" : "stat"} onRemove={removing(() => setMetric(null))}>
                      <Pick label="statistic" value={q.metric} onChange={(v) => setMetric(v as MetricId)}
                            options={METRIC_IDS.map((m) => ({ value: m, label: words(m) }))} />
                    </Chip>
                  )}

                  {(Object.keys(q.filters) as FilterField[]).map((f) => (
                    <Chip key={f} id={f} name={f} onRemove={removing(() => dropFilter(f))}>
                      <FilterValue field={f} value={q.filters[f]} data={data} onChange={(v) => setFilter(f, v)} />
                    </Chip>
                  ))}

                  {q.groupBy && (
                    <Chip key="groupBy" id="groupBy" name="one row per" onRemove={removing(() => patch({ groupBy: null, limit: null }))}>
                      <Pick label="one row per" value={q.groupBy} onChange={(v) => reshape({ groupBy: v as GroupBy })}
                            options={Object.keys(GROUP_BY).map((g) => ({ value: g, label: words(g) }))} />
                    </Chip>
                  )}

                  {q.bySeason && (
                    <Chip key="bySeason" id="season by season" name="season by season" onRemove={removing(() => setBySeason(false))}>
                      {null}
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
                      {unset.map((u) => <option key={u} value={u}>{MENU[u] ?? words(u)}</option>)}
                    </select>
                    {!isEmpty(q) && <button className="clear" onClick={() => set(EMPTY)}>clear</button>}
                  </motion.span>
                </AnimatePresence>
              </div>
            )}
          </div>

          <section className="answer-area" aria-label="the answer" aria-busy={hold}>
          <AnimatePresence initial={false}>
          {hold ? <Skeleton key="wait" /> : (
          <motion.div key="answer" {...CROSSFADE}>
          {/* Everything the app has to admit sits in one place, above whatever it answered. */}
          {read?.error && (
            <p className="hint" role="status">
              The model could not be reached, so only the parts that need none (names, seasons, overs)
              were filled in. The chips can do the rest.
            </p>
          )}
          {read?.unknown.map((u) => (
            <p className="hint" role="status" key={u.word}>
              No player is called “{u.word}”, so nobody was filtered on.{" "}
              <button onClick={() => retype(read.text.replace(u.word, u.canonical))}>ask about {u.canonical}</button>
            </p>
          ))}
          {read?.declined && <Said note={read.declined} kind="hint decline" set={set} />}
          {read?.notes.map((n) => <Said key={n.text} note={n} kind="hint" set={set} />)}
          {pooled && (
            <p className="hint">
              {(pooled.v as Scalar[]).length} {words(pooled.f)}s are added together into one row.{" "}
              <button onClick={() => pooled.spec.splitBy === "season" ? setBySeason(true) : reshape({ groupBy: pooled.spec.splitBy as GroupBy })}>
                give each one its own row
              </button>
            </p>
          )}
          {broken && <p className="decline" role="status">That link does not fit the vocabulary: {broken}.</p>}
          {result?.error && (
            <p className="decline" role="status">That question does not fit the vocabulary: {result.error}.</p>
          )}

          {!db && (
            <div className="boot" aria-label="loading">
              {failed ? (
                <p className="decline" role="alert">The database did not start: {failed}. Reloading usually fixes it.</p>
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
                  "Fan DRS runs on your device. The first visit downloads the whole IPL record, about 9MB, once. After that every answer takes a few milliseconds, and the numbers never leave your browser."}
              </p>
            </div>
          )}

          {db && isEmpty(q) && (
            <div className="empty">
              <p>
                {read?.declined ? "Nothing ran. Build it out of chips instead, or start from one of these:"
                  : read ? "Nothing in that question fits the vocabulary yet, so nothing ran. Build it out of " +
                        "chips instead. This is exactly the question worth telling us about. Or start from one of these:"
                      : "Type an argument above, or build one out of chips. A few that fans are having right now:"}
              </p>
              <ul className="examples">
                {EXAMPLES.map((x) => (
                  <li key={x.text}>
                    <button onClick={() => {
                      // The box says the question the chips now hold, not the last one typed.
                      if (askBox.current) askBox.current.value = x.text;
                      set(x.q);
                    }}><span>{x.view}</span>{x.text}</button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result?.rows && (
            <Answer rows={result.rows} q={result.q} trend={result.trend} total={result.total}
                    means={meansOf(result.q)} act={act} />
          )}

          {result?.rows && (
            <Share key={JSON.stringify(result.q)} line={shareLine(result.rows, result.q, read?.text, name)} />
          )}

          {/* Anything that ran can be wrong, and a question that fits nothing is the one most worth hearing. */}
          {db && (result?.rows || (read && isEmpty(q))) && (
            <Report question={read?.text ?? ""} q={isEmpty(q) ? null : q} />
          )}
          </motion.div>
          )}
          </AnimatePresence>
          </section>

          {/* ODC-BY asks for attribution wherever the data is used in public. */}
          <p className="credit">Ball-by-ball data from <a href="https://cricsheet.org">Cricsheet</a> (ODC-BY).</p>
        </div>
      </main>
    </div>
    </MotionConfig>
  );
}
