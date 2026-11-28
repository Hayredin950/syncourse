# Books and Ethiopian study content — plan

This is the working plan for the library beyond video courses: books, and the
material an Ethiopian university student actually revises from — lecture notes,
slides, tests, mid exams and final exams. It uses the taxonomy that already
exists in `Category` (parent/child) and `Resource` (`yearOfStudy`, `courseCode`,
book metadata, resource type), so the plan ships as content and curation rather
than a new subsystem.

## Who it is for

| Audience | What they need first | Where it lives |
| --- | --- | --- |
| Freshman | Orientation, common courses, study skills, past tests | `Ethiopian → Freshman` |
| Engineering student | Course notes, worked examples, labs, mid/final banks | `Ethiopian → University → <university> → Engineering` |
| Any university student | Books, lecture notes, slides, tests per course code | `Ethiopian → University → <university> → Year N → <course>` |
| Self-taught reader | Books and roadmaps, no campus attached | topic categories (Programming, Data & AI, …) |

A reader can browse the campus tree or the topic tree. The same resource may sit
in one campus category and carry topic tags; it is never duplicated into two
rows.

## Taxonomy

```
Ethiopian
├── Freshman
│   ├── Year 1
│   └── Year 2
├── University
│   ├── Addis Ababa University
│   │   ├── Year 1 … Year 5
│   │   └── Engineering / Medicine / Business …
│   └── <next university>
└── College
    └── <college> → <campus> → <department> → <year>
```

Rules:

- One category row per real place or level. Do not create a category for a
  course; a course is `courseCode` + `yearOfStudy` on the resource, not a tree
  node.
- Campus and college are siblings under `Ethiopian`, not children of a
  university, because a student often moves between them and searches by campus.
- `sortOrder` controls the shelf order: Freshman first, then universities
  alphabetically, then colleges.
- Icons are one emoji per node (`🎓`, `🏫`, `🧪`, `📘`), never text.

## Resource types

Already supported by the API and the card viewer:

| Type | Use | Required metadata |
| --- | --- | --- |
| `book` | A whole book or a licensed chapter | `bookAuthor`, `bookYear`; `bookIsbn`/`bookPublisher` when known |
| `notes` | Student or lecturer notes | `courseCode`, `yearOfStudy` |
| `lecture-notes` | Official course notes | `courseCode`, `yearOfStudy`, `lecturer` when known |
| `slides` | Deck used in class | `courseCode`, `yearOfStudy` |
| `test` | Quiz / worksheet | `courseCode`, `yearOfStudy` |
| `mid` | Mid-semester exam | `courseCode`, `yearOfStudy`, exam year |
| `exam` | Final exam | `courseCode`, `yearOfStudy`, exam year |

Never dump a type as free text. The ingest parser maps "mid", "midterm",
"mid-exam" to `mid`; "final", "final exam" to `exam`; "handout" to `notes`.
A resource whose type cannot be decided stays a draft, not a `note`.

## Books policy

Books are the highest-risk shelf, so the rule is explicit:

1. **Public domain or openly licensed** — publish the file, keep the licence and
   source URL on the detail page.
2. **In copyright and freely distributed by the rights holder** — publish only
   when the source page says redistribution is allowed; keep the source URL.
3. **In copyright and not licensed** — do **not** host the file. Publish a book
   record with cover, author, edition, ISBN and a "Find it" link to a legal
   seller or library. The record is still useful; the file is not ours to give.

Every book row must have an author. A row without an author is a draft. The
detail page already renders `bookAuthor`, `bookPublisher`, `bookEdition`,
`bookYear` and `bookIsbn`; fill them at ingest time, not later.

## YB recommendations

The YB list is a curated recommendation shelf, not a separate catalogue. Keep it
as a `Collection` (or a featured flag on the resource) with:

- the recommender's name and a link to the original recommendation,
- the reason in one sentence ("best first book on compilers for a self-taught
  reader"),
- the resource it points at, or a book record when we cannot host the file.

Do not copy a recommendation without attribution, and do not turn a personal
reading list into a claim that the university requires it. The card says
"Recommended by …", not "Course material".

## Pipeline

```
Telegram post / upload
  → draft (type, title, courseCode, year, campus, tags)
  → rights + duplicate check
  → guard (ads, mirrors, archives, leaked group links)
  → publish (Resource row + media)
  → announce (channel post, A–Z index, group copy)
```

- **Draft** — `telegram-ingest` already extracts title, type and course fields.
  The operator confirms the campus and course code.
- **Duplicate check** — same `courseCode` + title + file hash is a duplicate.
  Soft-delete the new row, keep the older one, and keep the audit trail.
- **Rights check** — books follow the policy above; notes and exams must not
  contain a seller's watermark or a "DM to buy" line.
- **Guard** — the content guard removes uploader ads, mirror links and leaked
  group invites. An archive is held until its manifest is reviewed.
- **Announce** — one channel post per resource, mirrored to the group, removed
  from the channel after 5–7 days and kept in the group. The pinned A–Z index
  is the permanent door.

## Campus grouping

- A student picks campus once in `/me` (`university`, `department`,
  `yearOfStudy`). The study shelf then defaults to that campus and year.
- The shelf shows: current-year notes and slides, then tests/mid/final for the
  same course codes, then books for the department.
- A course code is the join key. `CoSc 1011`, `Math 1011` and `Phys 1011` are
  distinct even when the titles look alike.
- If a campus has no material yet, show the national shelf for the same course
  code rather than an empty page.

## Community and fraud handling

The Telegram group is the support and trading-free community. The bot owns the
rules so a moderator is not the only line of defence.

**What the bot does**

- Deletes invite links, wallet numbers and "DM me to buy" messages from
  non-staff accounts.
- Flags repeated identical files posted by different accounts (stolen packs).
- Answers `/report` with a receipt and forwards the message to the admins.
- Keeps a strike count per Telegram id; three confirmed fraud reports mute the
  account and open a support ticket.
- Never accepts a payment screenshot as proof. Premium is unlocked only by the
  gateway's verified receipt, and a receipt can be claimed once.
- Refuses a second account claiming the same transfer, and says why.

**What a human does**

- Reviews a flagged pack before it is published.
- Handles appeals from `/support`; the ticket thread is the record.
- Removes a seller's branding and re-publishes only if the file is legitimate.

**What the group never becomes**

- No paid-file marketplace. Sellers are removed, not taxed.
- No public exam dumps sold as "leaks". A past exam is published only with its
  year and course code, and only when it is already circulating freely.
- No link to a file that the channel does not also hold, so a deleted post never
  leaves a dead paid link behind.

## Rollout

1. **Seed** — 20 freshman courses, 5 universities, one engineering department.
   Books: 10 public-domain or licensed titles plus 20 book records with legal
   links.
2. **Prove the shelf** — a freshman can open their campus, year and course code
   and find notes, slides and one past exam without searching.
3. **Widen** — add departments per university only when each has at least one
   note and one exam; otherwise the tree looks empty.
4. **Community** — turn on the fraud rules with a warning week, then enforce.
5. **Measure** — shelf open rate, resource download rate, report-to-removal
   time, and the share of tickets that are payment disputes (should fall as
   verification improves).

## Non-goals

- Scraping a university portal or a private group.
- Hosting a copyrighted book because "everyone shares it".
- A separate app for Ethiopian content. It is the same catalogue with a
  different front door.
- Selling exam answers or promising a grade.
