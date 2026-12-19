# Intent: #27 Timeline river: milestone pins, fuzzy-date bars, gap → to-do

There's no `<!-- sdlc:intent -->` comment on #27. This intent comes from the issue body and the
owner's triage report (the only comment). None of the report's seven open questions has an answer
on the issue. The spec settles each one with a stated default, marked **decided in the spec**.
The owner can change any of them at spec review.

## What the owner asked for

Add three things to the Explore **River** lens (`web/src/River.tsx`):

1. **Milestone pins** below the river for key dated events (births, moves, marriages, new jobs),
   with labels that don't overlap.
2. **Blurred bars** over the full range of a fuzzy date (year, decade or approx precision). Today
   these items only show in the year detail's "Sometime in <year>" card.
3. **Gap → to-do:** tapping a hatched gap offers "Add a gap to-do" or "Interview me about these
   years", the same flow as a Converse suggestion (Ideas).

These came out of a gap analysis of `main` against the Interface Design doc and
`docs/ui-build-plan.md`. Phase 4 of that plan says: "Not done here: gap to-dos from the hatched
gaps…".

## The open questions, decided in the spec

| # | Question | Decided in the spec |
|---|----------|---------------------|
| 1 | What counts as a milestone, and the cap when they're dense | Dated events of kind birth, death, marriage, divorce, adoption, graduation, move or job, from entries and contact records, plus the start of each span of the owner's **home** role (a move) and **work** role (a new job). Generic `milestone` events and event tags aren't pins. The server returns up to 200, picked by kind rank. The client labels what fits in its lanes and draws the rest as unlabeled pins. |
| 2 | Owner only, or family too | The owner and immediate family: parents, children, siblings, spouse or partner. An entry event naming no one counts as the owner's, since the journal is first person. Without a `relationship: self` record, only those unnamed entry events and role starts count. |
| 3 | Do bars replace the "Sometime in" card? Do fuzzy items spread across their interval in the counts? | Bars **add to** the river. The "Sometime in" card stays. Streamgraph counts don't change: an item still counts once, in its start year. |
| 4 | Bars wider than the zoom window, or over gaps | Bars are clipped at the plot edge, with a chevron (‹ ›) on the clipped side. Empty years covered by a decade or approx bar become **rough gaps**: lighter hatching, labelled `ROUGH · a–b`, with the same menu. |
| 5 | Does the to-do POST take `gap_from`/`gap_to`? Dedupe? | It doesn't today. The route gets both fields, and gap to-dos stop getting the default `work` tag. The river response lists open gap to-dos, so a gap that already has one shows `· TO-DO` and its menu says so. Each range gets a fixed title ("Write about 2019–2021"), so the store's existing dedupe catches a second tap. |
| 6 | Opening question for "Interview me", and the narrow layout | The opening asks for the outline first (home, work, who was around), as the interview-me skill does. The context tells llacer to follow interview-me for that period only. Explore switches to Converse on every layout, as Health's "Ask" does. |
| 7 | Table equivalents | The `rv-data` block gets a Milestones table and a Gaps list with both actions. The SVG stays `role="img"`, and the table is the accessible path. |

## Out of scope (from the triage)

- Web tests (#32 has no harness yet). Tests go on the server side.
- Converse's orb over Explore in voice mode (#33).
