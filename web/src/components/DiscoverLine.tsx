// The pieces of a Discover entry that say what it is about (pages/Discover.tsx draws them): the "Subject: what
// happened" line with its chips and its opened body (SubjectLineBlock), the kind chip and "about ..." beside it
// (KindTag), the small origin line under a header (OriginLine: the post or X account, the deployer), a single coin's
// one compact line (SoloLine), and a coin row's own chips and its one muted line (RowTags: its deployer, the "Open post"
// link of a coin with nothing to say). Kept apart from
// the page so they can be rendered on their own (test/discover-line.test.mts): no stylesheet, no wallet, no trade.
// Every class starts with "dsc-" (components/dsc.css, loaded by the page). Every text is a stranger's or a model's:
// React text nodes only. The pragma gives tsx (the tests, which read the root tsconfig without `jsx`) the build's JSX runtime.
/** @jsxRuntime automatic */
import { useId, useState, type ReactNode } from "react";
import {
  COPIES_TITLE, LEFT_PILL, LINE_NOTE, MOVED_PILL, MOVED_TITLE, NO_POST_TEXT,
  aboutBeside, cardPostHref, copiesMark, dustChip, keySpans, rowDeployer,
  type AlsoAboutItem, type CueView, type EarlierView, type KindView, type OriginPart, type StoryShown, type SubjectLine, type UpdatesView,
} from "../lib/discover";
import type { StoryCard } from "../lib/api";
import { NARRATIVE_FOOT } from "../lib/narrative";

/// What the link to a post says, on a plain row and in an opened line.
export const OPEN_POST = "Open post";
/// A single coin with nothing to say (no subject line): what its plain row shows under the name (RowTags `sub`), a
/// link to the post its card links, rebuilt from the post's id; nothing without a post.
export const plainRowSub = (card: Pick<StoryCard, "post"> | null | undefined): { text: string; href: string } | undefined => {
  const href = cardPostHref(card);
  return href ? { text: OPEN_POST, href } : undefined;
};

export const XIcon = <svg className="dsc-x" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.8 3h3.1l-6.8 7.8 8 10.2h-6.3l-4.9-6.4L5.3 21H2.2l7.3-8.3L1.8 3h6.4l4.4 5.9L17.8 3Zm-1.1 16.2h1.7L7.4 4.7H5.6l11.1 14.5Z" /></svg>;

/// A row's own chips, on one small line under its name: who launched it ("by 7xQa…3fAb · 4 in 24 h", the full wallet in
/// its title), "No longer listed" for a row kept only while the page is in use (the dimming alone says nothing to a
/// screen reader; "Moved to another story" when the coin is still listed elsewhere), why a dust row is dust, and "×3
/// copies" on a row others are folded under. `sub`: a single coin's post link, one muted line under its name; `line`:
/// a single coin's compact story line (SoloLine), drawn first. No story line, AI badge or theme otherwise: the story is
/// said once, in its header.
export function RowTags({ r, sub, line }: { r: StoryShown; sub?: { text: string; href: string | null } | null; line?: ReactNode }) {
  const copies = copiesMark(r), dust = dustChip(r.reason), dep = rowDeployer(r);
  const link = sub && sub.text ? (
    <span className="dsc-csub">
      {sub.href
        ? <a href={sub.href} target="_blank" rel="noopener noreferrer" title={`Open the post on X. ${NARRATIVE_FOOT}`}>{XIcon}<span>{sub.text}</span></a>
        : <span>{sub.text}</span>}
    </span>
  ) : null;
  if (!copies && !dust && !r.left && !dep) return <>{line}{link}</>;
  return (
    <>
      {line}
      {link}
      <span className="dsc-ptags">
        {dep && (
          <span className="dsc-dep" title={dep.title}>
            <span className="dsc-dep-w">{dep.text}</span>
            {dep.launches && <><span className="dsc-dot" aria-hidden="true"> · </span><span>{dep.launches}</span></>}
          </span>
        )}
        {r.left && (r.moved
          ? <span className="dsc-pill sm st-left" title={MOVED_TITLE}>{MOVED_PILL}</span>
          : <span className="dsc-pill sm st-left" title="The server stopped listing this coin; the row goes once the page is idle">{LEFT_PILL}</span>)}
        {dust && <span className="dsc-chip" title={dust.title}>{dust.text}</span>}
        {copies && <span className="dsc-chip" title={COPIES_TITLE}>{copies}</span>}
      </span>
    </>
  );
}

/// What a story is about, beside its header line: a small chip ("News", "Meme", "Person", ...; lib/discover.ts
/// kindView) and "about Elon Musk" in plain words when the subject does not already say it. Nothing without a kind.
/// `hideWord`: the chip's word is left out (a News pill on the same card already says "News"); "about ..." stays.
export function KindTag({ k, subject, hideWord }: { k: KindView | null; subject?: string | null; hideWord?: boolean }) {
  if (!k) return null;
  const about = aboutBeside(k, subject);
  if (hideWord && !about) return null;
  return (
    <span className="dsc-kindt">
      {!hideWord && <span className="dsc-kind" title={k.title}>{k.text}</span>}
      {about && <span className="dsc-about">about {about}</span>}
    </span>
  );
}

/// The one "why now" pill after a story's kind (lib/discover.ts cueView): a dot and a word ("News · Watcher.Guru 02:33",
/// "Update · 10 h", "Back after 11 d", "New"), the note in its title. A plain span: never a button, a link or a tab stop
/// (with a post it sits inside the line's <summary>, which is the focus stop and reads it out). A phone shows the short
/// form (the News time dropped). Both drawn copies are hidden from screen readers (one of them is display:none at each
/// width); a screen reader hears the hidden `speak` text instead ("Update 10 h ago"; News with its note), at every
/// width and once. Nothing without a cue.
export function CuePill({ c }: { c: CueView | null }) {
  if (!c) return null;
  return (
    <span className={`dsc-pill sm dsc-cue dsc-cue-${c.pill}${c.quiet ? " dsc-cue-quiet" : ""}`} title={c.title}>
      <i aria-hidden="true" />
      <span className="dsc-cue-full" aria-hidden="true">{c.text}</span>
      <span className="dsc-cue-short" aria-hidden="true">{c.short}</span>
      <span className="dsc-vh">{c.speak}</span>
    </span>
  );
}

/// A single coin's one compact line under its name: its kind and "about ...", then its story line cut to one line
/// (the whole of it in the title), the "AI" mark of a model's line, and a link to its post on X. Nothing when it has
/// neither a kind nor a line. Text nodes only.
export function SoloLine({ L, k }: { L: SubjectLine | null; k: KindView | null }) {
  if (!L && !k) return null;
  const said = L ? (L.quote ? `“${L.happened}”` : L.happened) : "";
  const title = [k?.title, L ? `${L.subject}: ${said}` : "", L?.badge?.title].filter(Boolean).join(" · ");
  return (
    <span className="dsc-csub dsc-solo-ln" title={title}>
      <KindTag k={k} subject={L?.subject} />
      {L && <span className="dsc-solo-t"><b>{L.subject}:</b> {said}</span>}
      {L?.badge && <span className="dsc-ln-ai" aria-hidden="true">{L.badge.text}</span>}
      {L?.href && <a className="dsc-solo-x" href={L.href} target="_blank" rel="noopener noreferrer" title={`Open the post on X. ${NARRATIVE_FOOT}`}>{XIcon}<span className="dsc-vh">Open the post on X</span></a>}
    </span>
  );
}

/// The "Subject: what happened" line (lib/discover.ts subjectLine), the same on a single coin's card and in a story's
/// header: the subject in the accent with a colon, then the sentence in a quieter ink with its key points (`L.keys`:
/// names, the thing that is new, lib/discover.ts keySpans) as <mark>s in the brightest ink, so a glance catches them
/// (two lines at most, never cut to one with an ellipsis; the poster's own words in quote marks have none); on the right, small and muted, the "AI" badge of a model-written line, the chips that say where it
/// came from ("via quoted post @handle", "quoted post from 2024", "post does not name this coin", "AI group", "no
/// post": facts about our own data, kept out of the sentence), who posted and how long ago (an outlined chip for a post
/// older than a week); on a phone that sits on its own short line under the sentence. With a post the line is the
/// summary of a native <details>: hovering shows the poster's own words, a click, a tap or Enter opens them in full,
/// and the post it quotes under them, each with its handle and a link to the post on X (rebuilt from the id); a
/// model-written line also carries the note that a model wrote the summary. Without a post there is nothing to open
/// and it is plain text. Every text is a stranger's or a model's: React text nodes only.
/// `pill`: a state pill drawn before the subject (a story that left the read). `bare`: an origin line under it already
/// says who posted and when (OriginLine), so the summary does not say it again (the opened body still does). `foot`: one
/// more quiet note at the end of the opened body (a News pill's note, for screens that cannot hover).
export function SubjectLineBlock({ L, pill, bare, foot }: { L: SubjectLine; pill?: ReactNode; bare?: boolean; foot?: string }) {
  const cls = `dsc-ln${L.tone === "personal" ? " dsc-ln-personal" : L.tone === "light" ? " dsc-ln-light" : ""}${L.quote ? " dsc-ln-quote" : ""}`;
  const inner = (
    <>
      <span className="dsc-ln-t">
        {pill}
        <b className="dsc-ln-s">{L.subject}:</b>{" "}
        <span className="dsc-ln-h">{L.quote ? `“${L.happened}”` : keySpans(L.happened, L.keys).map((p, i) => (p.key ? <mark key={i} className="dsc-key">{p.text}</mark> : p.text))}</span>
      </span>
      {/* the meta also carries the mark that the line opens (dsc.css), so a line with something to open keeps it */}
      {(L.badge || L.chips.length > 0 || (!bare && (L.who || L.when || L.old)) || L.href || L.words || L.quoted) && (
        <span className="dsc-ln-m">
          {L.badge && <span className="dsc-ln-ai" title={L.badge.title}>{L.badge.text}<span className="dsc-vh">: {L.badge.title}</span></span>}
          {L.chips.map((c) => <span key={c.text} className="dsc-ln-chip" title={c.title}>{c.text}<span className="dsc-vh">: {c.title}</span></span>)}
          {!bare && L.who && <span className="dsc-ln-who">{L.who}</span>}
          {!bare && (L.old ? <span className="dsc-ln-old" title="How old the linked post is">{L.old}</span> : L.when && <span className="dsc-ln-when">{L.when}</span>)}
        </span>
      )}
    </>
  );
  if (!L.href && !L.words && !L.quoted) return <div className={cls}><div className="dsc-ln-sum">{inner}</div></div>;
  const open = (href: string | null) => href && <a className="dsc-link" href={href} target="_blank" rel="noopener noreferrer" title={`Open the post on X. ${NARRATIVE_FOOT}`}>{XIcon}{OPEN_POST}</a>;
  const words = (w: string | null) => (w ? <p className="dsc-ln-words">{w}</p> : <p className="dsc-ln-words dsc-ln-nowords">{NO_POST_TEXT}</p>);
  const Q = L.quoted;
  return (
    <details className={cls}>
      <summary className="dsc-ln-sum" title={L.words ? `${L.who ? `${L.who}: ` : ""}${L.words}` : undefined}>{inner}</summary>
      <div className="dsc-ln-body">
        {Q ? (
          <>
            {/* two posts: the starting post, then the post it quotes, each under who wrote it and with its own link */}
            <div className="dsc-ln-post">
              <p className="dsc-ln-by">{["Starting post", L.who, L.old ?? L.when].filter(Boolean).join(" · ")}</p>
              {words(L.words)}
              {L.href && <p className="dsc-ln-foot">{open(L.href)}</p>}
            </div>
            <div className="dsc-ln-post">
              <p className="dsc-ln-by">{["Quoted post", Q.who, Q.old ?? Q.when].filter(Boolean).join(" · ")}</p>
              {words(Q.words)}
              {Q.href && <p className="dsc-ln-foot">{open(Q.href)}</p>}
            </div>
            {L.auto && <p className="dsc-ln-foot"><span>{LINE_NOTE}</span></p>}
            {foot && <p className="dsc-ln-foot dsc-cue-note"><span>{foot}</span></p>}
          </>
        ) : (
          <>
            {words(L.words)}
            <p className="dsc-ln-foot">
              {L.auto && <span>{LINE_NOTE}</span>}
              {open(L.href)}
            </p>
            {foot && <p className="dsc-ln-foot dsc-cue-note"><span>{foot}</span></p>}
          </>
        )}
      </div>
    </details>
  );
}

/// The origin line under a header (lib/discover.ts originParts): small and quiet, its parts joined by " · ", e.g.
/// "From @zoo's post · 2 h ago · Deployed by 7xQa…3fAb · 4 launches in 24 h · 3 deployers" (a newer server adds the
/// poster's curated name and counts after the time: "Elon Musk · 207 coins from their posts"). The post and the X account
/// open on x.com in a new tab (links rebuilt by the page, never the server's); the wallet is shortened, its full
/// address in the title. Nothing when there is no origin (an older server). Text nodes only.
export function OriginLine({ parts }: { parts: readonly OriginPart[] | null }) {
  if (!parts || !parts.length) return null;
  return (
    <p className="dsc-origin">
      {parts.map((p, i) => (
        <span key={p.key} className={`dsc-or-${p.key}`}>
          {i > 0 && <span className="dsc-dot" aria-hidden="true"> · </span>}
          {p.href
            ? <a href={p.href} target="_blank" rel="noopener noreferrer" title={p.title}>{p.text}</a>
            : <span title={p.title}>{p.text}</span>}
        </span>
      ))}
    </p>
  );
}

/// A story's updates (lib/discover.ts updatesView), one quiet line under its header: "Update 2 h ago · 9 new coins ·
/// story since Nov 27", no badge, no colour. A click (or Enter) opens its updates, oldest first, one line each: when,
/// what happened (a post line's words; left out when there are none), the poster's @handle linked to the post on X, and
/// how many coins it brought. Nothing without updates. Text nodes only.
export function UpdatesLine({ u }: { u: UpdatesView | null }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!u) return null;
  return (
    <div className="dsc-upd">
      <button type="button" className="dsc-upd-line" aria-expanded={open} aria-controls={id} title={u.title} onClick={() => setOpen((v) => !v)}>{u.line}</button>
      {open && (
        <ol id={id} className="dsc-upd-list" aria-label="Updates of this story, oldest first">
          {u.items.map((x) => (
            <li key={x.key}>
              <span className="dsc-upd-when">{x.when}</span>
              {x.text && <span className="dsc-upd-t">{x.text}</span>}
              {x.who && (x.href
                ? <a className="dsc-upd-who" href={x.href} target="_blank" rel="noopener noreferrer" title={`Open the post on X. ${NARRATIVE_FOOT}`}>{x.who}</a>
                : <span className="dsc-upd-who">{x.who}</span>)}
              <span className="dsc-upd-n">{x.coins}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/// "Earlier, 19 d ago: <the old post's line> · @handle": a card whose old post no longer leads (its new coins do), one
/// quiet line under the origin, the handle linked to the post on X. Nothing without it. Text nodes only.
export function EarlierLine({ e }: { e: EarlierView | null }) {
  if (!e) return null;
  return (
    <p className="dsc-earlier" title={e.title}>
      <span className="dsc-earlier-t">{e.text}</span>
      {e.who && (e.href
        ? <> <span className="dsc-dot" aria-hidden="true">·</span> <a className="dsc-upd-who" href={e.href} target="_blank" rel="noopener noreferrer" title={`Open the post on X. ${NARRATIVE_FOOT}`}>{e.who}</a></>
        : <> <span className="dsc-dot" aria-hidden="true">·</span> <span className="dsc-upd-who">{e.who}</span></>)}
    </p>
  );
}

/// "Also about Trump: <title>": another story on the page about the same subject, one quiet line each; a click scrolls
/// to that story (`go`), drawn only when it is on the page (`has`). Nothing otherwise. Text nodes only.
export function AlsoAbout({ items, has, go }: { items: readonly AlsoAboutItem[]; has: (key: string) => boolean; go: (key: string) => void }) {
  const shown = items.filter((x) => has(x.key));
  if (!shown.length) return null;
  return (
    <p className="dsc-also">
      {shown.map((x) => <button key={x.key} type="button" className="dsc-also-b" onClick={() => go(x.key)}>{x.text}</button>)}
    </p>
  );
}
