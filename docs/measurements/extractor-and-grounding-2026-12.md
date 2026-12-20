# The lesson extractor and the grounding check on 30 public postmortems

Measured 2026-12-10 on `main` at **08d7087**, offline: no AI call, no Forge call, no Jira. Script:
`scripts/measure-extractor.mjs`. Corpus (addresses only): `postmortem-corpus-2026-12.json`. Grounding candidates:
`grounding-candidates-2026-12.json`. The postmortems themselves are not in this repository.

**In short.** The rule-based extractor recognised a lessons heading in **4 of 30** public postmortems (13 %); it proposed
nothing for the other 26. Where it did, it proposed a median of **8** lessons, of which **16 of 28 (57 %)** were real
lessons by hand. The grounding check found **12 of 12** lessons copied word for word, **4 of 12** faithful
paraphrases, and **0 of 12** invented lessons: no invented lesson was ever marked *Found in the postmortem*. Two edge
cases out of eight fooled it (an antonym without a prefix, a number written as a word). Public postmortems are not
what the extractor was built for — it reads the description of a Jira incident under the headings the panel names —
and these numbers say how far it gets on text it was never shaped for. A team without that habit is better served by
the README's [No postmortem process? One sentence is enough](../../README.md#no-postmortem-process-one-sentence-is-enough).

## Why this was measured

Until this measurement there was none of how *Propose lessons from description* (the
extractor, `jira-app/src/core/extract.js`) and the grounding of AI-drafted lessons (decision M, A7;
`jira-app/src/core/grounding.js`) behave on postmortems written by other people. Everything we had checked before was
written by us, in our own template.

## Method

**Corpus.** 30 public postmortems and incident reports from 26 organisations, fetched on 2026-12-10: engineering
blogs (GitLab, Cloudflare, GitHub, Slack, Meta, Datadog, Spotify, Monzo, Allegro, GoCardless, SourceHut and others),
vendor summaries in prose (AWS), status-page postmortems (Google Cloud, Discord), long-form reviews (Atlassian,
Roblox), security incident reports (CircleCI, Matrix.org, PyPI), a wiki template (Gentoo), a forum post (Let's
Encrypt), a plain-text mail (Tarsnap), a monthly availability report (GitHub) and the example postmortem of Google's
SRE book. The list was drawn up before anything was run through the extractor. Of a first list of 35, eight did not
fetch (403, 404, a redirect to an index page) and three were not a single incident (an index page, a status page with
no postmortem text, a page rendered by script only); one more was the fourth from one organisation. Replacements came
from a second list of 18, taken in its order, at most two per organisation. The full list with addresses and titles is
in `postmortem-corpus-2026-12.json`.

**As a description.** Each page is read the way a person pasting it into a Jira description would leave it: headings
stay headings, list items stay list items, paragraphs stay paragraphs, table cells become paragraphs (as Jira's
document format holds them), code blocks and the site's navigation are dropped. The script turns that into the block
list `adf.js` makes of a description, so the extractor sees what it would see in Jira. The conversion is a small rule
set in the script, not a browser; on some pages it kept leftovers of the site (*Related tags* after the article, a
footnote number after a heading), which the findings below name where they mattered.

**Extractor.** `extractLessons(blocks)` exactly as *Propose lessons from description* calls it
(`resolvers/index.js`). Recorded per postmortem: whether a lessons heading was recognised, how many lessons were
proposed, and, by hand, how many of them are real lessons.

*Real lesson*, as judged: a statement a person would keep as a lesson after light editing at most — something the
team learned or will do or check differently. *Noise*: a table's column header or a single cell (*Owner*, a person's
first name, *mitigate*), a status note (*Done: …*, *In-Progress: …*), a bare link, an introductory sentence. One
judge (the author of this measurement), no second reader; the judgement per proposal is in the corpus file by the
proposal's hash, so it can be disputed line by line.

Also by hand: for each postmortem, the heading under which it says what it learned or will change, if it has one, and
whether that heading lies past the first 6,000 characters of the description — the part an AI client is given
(`MAX_POSTMORTEM` in `core/draft.js`) and the part its drafts are grounded against.

**Grounding.** From six of the postmortems (Datadog, Stripe, Cloudflare 2025, Monzo, Gentoo, Discord), six candidate
lessons each, 36 in all: two sentences copied word for word from the postmortem's own lessons or remediations, two
faithful paraphrases of them written as an AI would write a lesson, and two invented lessons on the same topic that the
postmortem does not state. The paraphrases and invented lessons were written before the check was run and were not
revised after it. Eight edge cases are counted apart. Each candidate goes through `groundLesson` twice: against the
source the app builds (the description as the AI client was given it, cut at 6,000 characters; no comments), and
against the whole description, to tell the cut from the matching.

## Results: the extractor

| Postmortem | Characters | Lessons heading recognised | Proposed | Real (by hand) | Its own heading for lessons, by hand | That heading past 6,000 characters |
|---|---:|---|---:|---:|---|---|
| Google SRE book, example | 9,127 | yes (*Action Items:*, *Lessons Learned*) | 10, cut | 2 | Lessons Learned | no |
| GitLab 2017 | 24,980 | no | 0 | — | Improving recovery procedures | yes |
| Cloudflare 2019 | 26,457 | no | 0 | — | What's happened since last Tuesday | yes |
| Cloudflare 2025 | 17,996 | no | 0 | — | Remediation and follow-up steps | yes |
| AWS S3 2017 | 5,562 | no | 0 | — | none: prose | — |
| AWS 2021 | 24,782 | no | 0 | — | none: prose | — |
| GitHub 2018 | 17,473 | no | 0 | — | Next steps | yes |
| Slack 2021 | 11,405 | no | 0 | — | none: prose | — |
| Atlassian 2022 | 51,048 | no | 0 | — | How will we improve? | yes |
| Fastly 2021 | 2,622 | no | 0 | — | Where do we go from here? | no |
| Meta 2021 | 6,822 | no | 0 | — | none: prose | — |
| Roblox 2021 | 31,943 | no | 0 | — | Further Analysis and Changes Resulting from the Outage | yes |
| Stripe 2019 | 7,827 | no | 0 | — | Remediations | yes |
| Mozilla 2019 | 4,468 | no | 0 | — | none: prose | — |
| Datadog 2023 | 13,240 | yes (*Lessons learned*) | 6 | 5 | Lessons learned | yes |
| CircleCI 2023 | 15,570 | no | 0 | — | What we learned from this incident and what we will do next | yes |
| CrowdStrike 2024 | 17,144 | no | 0 | — | How Do We Prevent This From Happening Again? | yes |
| Spotify 2022 | 2,853 | no | 0 | — | Where do we go from here? | no |
| Matrix.org 2019 | 40,195 | no | 0 | — | Remediations | yes |
| GoCardless 2017 | 21,193 | no | 0 | — | What's next? | yes |
| Google Cloud 2025 | 20,739 | no | 0 | — | What is our immediate path forward? | yes |
| Monzo 2019 | 16,793 | no | 0 | — | To stop this happening again, we're making some changes | yes |
| Allegro 2018 | 13,048 | no | 0 | — | none: prose | — |
| SourceHut 2024 | 18,931 | no | 0 | — | What's next | yes |
| PyPI 2024 | 5,660 | no | 0 | — | Takeaways | no |
| Gentoo 2018 | 13,641 | yes (*Lessons*, *Action items*) | 10, cut | 7 | Lessons | no |
| Let's Encrypt 2020 | 6,527 | no | 0 | — | none: prose | — |
| Tarsnap 2023 | 6,088 | no | 0 | — | none: prose | — |
| GitHub, November 2023 report | 1,843 | no | 0 | — | none: prose | — |
| Discord 2022 | 9,509 | yes (*Action Items / Response*) | 2 | 2 | Action Items / Response | yes |

| | |
|---|---|
| Postmortems with a lessons heading recognised | **4 of 30** (13 %); 26 of 30 (87 %) proposed nothing |
| Postmortems that have a section for lessons, by hand | 21 of 30; the extractor recognised 4 of them |
| Postmortems with no such section (lessons in prose, or none) | 9 of 30 |
| Lessons proposed, median | 0 over all 30; **8** where a heading was recognised (2, 6, 10, 10) |
| Real lessons among those proposed, by hand | **16 of 28 (57 %)**: 2 of 10, 5 of 6, 7 of 10, 2 of 2 |
| Cut at the limit of 10 proposals | 2 (Google SRE example, Gentoo); Gentoo had 17 action items |
| A root cause section recognised (the rationale) | 3 of 30 |
| Longer than Jira's default limit of a description (32,767 characters) | 2 (Atlassian, Matrix.org): they would not fit whole |

What the numbers say:

- **The vocabulary of public postmortems is open.** The 17 sections for lessons the extractor did not recognise use
  14 different headings; no single name it lacks would add more than two (*Remediations*, *Where do we go from here?*,
  *What's next*). Widening the list would chase that one heading at a time. The extractor's list is deliberately
  short, the panel names the headings it reads, and the README tells a team to write the lesson under one of them —
  or to skip the document and write the one sentence.
- **Where a heading is recognised, the list is noisy, and the noise has a shape.** Of the 12 noise proposals, 7 come
  from one action-item table (defect 1 below), 1 is a footnote number the web page left after that table's heading,
  3 are status notes and links nested in an action-item list (defect 2), and 1 is an introductory sentence. A prose
  lessons section (Datadog) gave 5 real lessons of 6; a list of action items (Gentoo, Discord) gave 9 of 12.
- **Nothing here becomes a check by itself.** Every proposal is *Proposed* until a person confirms it, edits it or
  rejects it; the noise costs a click each, not a wrong gate.

## Results: grounding

Against the **whole description** (how well the matching works):

| Candidate | Found in the postmortem | Not in the postmortem |
|---|---:|---:|
| Word for word (12) | **12** | 0 |
| Faithful paraphrase (12) | **4** | 8 |
| Invented (12) | **0** | 12 |

Against the **source the app builds** (the first 6,000 characters of the description): 1 of 12 word-for-word
candidates is found, the other 11 are not in the postmortem, because the sentences they copy lie past the 6,000
characters (finding 4 below); paraphrases 0 of 12; invented 0 of 12.

The 8 paraphrases not found, by cause: **four merge two sentences** of the source into one lesson — the check
matches one sentence at a time, and in two of them a negation from the second sentence (*or not at all*, *without
crash looping*) made the lesson disagree with the first; **four use other words** for the same thing and fall below the
threshold of 60 % of the lesson's significant words, at least four (*tell customers … how to reach them* against
*sharing guidance … how to access them*, 4 of 8; *validate … as strictly as* against *hardening … in the same way*, 5
of 9; *GitHub organization* against *GH*, 4 of 7; *make fewer people owners* against *reduce number of people with …
owner power*, 3 words, below the minimum of 4).

Edge cases (against the whole description):

| Case | Expected | Result |
|---|---|---|
| Negation flipped (*Do not send … in a single TCP packet*) | not found | not found ✓ |
| Double negation, same meaning (*Never ingest … without the hardening …*) | found | found ✓ |
| Number changed (*90d* → *30d*) | not found | not found ✓ |
| Number kept, words reordered | found | found ✓ |
| Word of direction added (*restart … before forcing the election*) | not found | not found ✓ |
| Antonym by a prefix (*documented* → *undocumented*) | not found | not found ✓ |
| Antonym without a prefix (*Enabling … kill switches* → *Disable … kill switches*) | not found | **found ✗** |
| A number written as a word (*within a minute* → *within five minutes*) | not found | **found ✗** |

In both failures the panel shows the source sentence as the quote, so a person reading *Found in the postmortem:
"Enabling more global kill switches …"* under *Disable global kill switches* can see the mismatch; the check does not.

## Findings and defects (recorded, not fixed: feature freeze of 2026-12-10)

1. **Extractor: an action-item table becomes one proposal per cell.** The Google SRE example keeps its action items
   in a table (Action Item, Type, Owner, Bug). Jira holds a pasted table as cells with paragraphs, `adf.js` reads each
   as a paragraph, and the extractor proposes the column headers, the type, the owner's first name and the status as
   lessons of their own — 7 of the 10 proposals (an eighth is a footnote number the web page put after *Action
   Items:*, which a description typed in Jira would not have). A table is a common form for action items (it is the SRE book's own
   template). A person's name proposed as a lesson is also personal data in a lesson's text.
2. **Extractor: notes nested under an action item become lessons.** In Gentoo's list, a status line under an item
   (*Done: …*, *In-Progress: …*) and a bare link are list items of their own, so they are proposed (3 of 10).
3. **Extractor: *Lessons learned* in the classic form holds observations.** The SRE example's *Lessons Learned* has
   *What went well*, *What went wrong* and *Where we got lucky* as bold paragraphs, not headings, so the section runs
   on and their seven items (*Monitoring quickly alerted us …*) are proposals too. In this run they fell past the cut
   at 10, so they do not appear in the numbers above; with a shorter action table they would.
4. **Grounding and drafting: the lessons usually lie past the 6,000 characters an AI client is given.** On **16 of
   the 21** postmortems with a lessons section, that section starts after the first 6,000 characters of the
   description. An AI client drafting lessons (Rovo agent, MCP, Forge LLM) is given only those 6,000 characters, so on
   a long postmortem it drafts from the summary and the timeline, and even a lesson it quoted word for word from the
   end would be marked *Not in the postmortem*. This is consistent — the check runs against what the client was
   given — but it means AI drafting is weakest on exactly the long, careful postmortems. The rule-based extractor
   reads the whole description and is not affected.
5. **Grounding wording: *Not in the postmortem* is not proof that the AI made it up.** 8 of 12 faithful paraphrases
   were not found. The panel's text under the lozenge says *Written by the AI, not found in the incident's description
   or comments*, the Rovo agent is told to say *written by the AI*, and the README says a lesson "the AI wrote itself
   shows Not in the postmortem". The measured meaning is narrower: the check could not find it in one sentence of the
   text. The precision of *Found* held (no invented lesson was found); its recall on paraphrases is low, by design of
   a check that prefers a missed match to a false quote.
6. **Grounding: antonyms without a prefix and numbers written as words pass** (two edge cases above). The check knows
   negations, negating prefixes (*un-*, *non-*), digits with their units, bounds and words of direction; it has no
   list of antonyms and does not read numbers spelled out.

## Reproduce

```bash
node scripts/measure-extractor.mjs fetch /path/to/a/folder/of/your/own
```

```bash
node scripts/measure-extractor.mjs measure /path/to/a/folder/of/your/own
```

`measure` prints the tables above as JSON (add `--texts` to see the proposals themselves); `blocks <folder> <id>`
shows the blocks one page turns into. Pages change: a word-for-word candidate is named by its sentence's position and
the hash of its text, and the script reports a changed sentence instead of measuring a different one; a proposal whose
hash the hand judgement does not name is reported as unjudged.
