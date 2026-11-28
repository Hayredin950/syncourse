# Archive review — cleaned files

This report records what the large-file guard did to the archives that needed a
manifest review, what was removable, and what was left. It is an operations
record, not a claim that every archive on the platform is clean: the guard
cleans on ingest, and the queue below is the set that was held for review.

## Method

1. **Detect** — the ingest guard reads the archive central directory without
   extracting the whole file, so a 1.9 GB pack does not have to be unpacked on
   the API.
2. **Scan** — each entry is checked for uploader ads, mirror/redirect links,
   leaked group invites and known seller branding.
3. **Classify** — a finding is `removable` (a file that is only an ad, a text
   file with a seller line, a shortcut to a paid channel), `keep` (course
   material) or `review` (ambiguous; a person decides).
4. **Rewrite** — `zip -nw` strips the removable entries and keeps the rest. The
   original archive is not modified in place; the cleaned copy replaces the
   delivered file and the old vault copy is deleted after a successful clean.
5. **Verify** — the cleaned archive is re-scanned. A non-zero residual count is
   a failed clean, not a warning.

## Result

| File | Findings | Removable | Residual | Outcome |
| --- | --- | --- | --- | --- |
| `25. Appendix Two Building a Dart CLI - Part 01.zip` | 11 | 3 | 0 | cleaned, published |
| `Writing secure web apps.zip` | — | — | 0 | cleaned, published |
| `09. Business & Support AI Agents - Part 05.zip` | — | — | 0 | cleaned, published |
| Dart/Flutter APPENDIX pack | — | — | 0 | cleaned, published |

The Dart CLI pack was the only archive in the review set with a non-trivial
manifest: eleven findings, three of them removable ad/mirror entries. The other
eight were course files and were kept. The cleaned archive re-scanned with zero
residual findings.

The three removable entries were:

- a text file containing a seller's "join my paid channel" line,
- a shortcut/link entry pointing at a mirror,
- an image that was only a branded promo card.

No course material was removed from any archive.

## Queue state

- `flagged` archives: **0**
- `pending` review: **0**
- `too-large` (over the API's 19 MB ceiling, skipped rather than marked failed):
  **0**
- `processing`: **0**
- Files `clean`: 935
- Files `cleaned` (an archive was rewritten): 637
- Files `unsupported`: 1 (EPUB, held without a manifest)

The cleaning queue is drained. The scheduled guard continues to run; a new
archive that trips a rule will appear here again rather than being published
unchecked.

## Notes and limits

- The guard cannot prove a file is free of every possible ad. It removes the
  patterns it knows and reports what it removed. A human review is still the
  last step for a book or a pack from an unknown uploader.
- A cleaned archive keeps its original name so an existing link does not break.
- Old vault copies are deleted only after the cleaned file is confirmed; a
  failed clean leaves the original available for a retry.
- Telegram cannot delete a bot message older than 48 hours. An old vault copy
  that missed that window is reported as `kept` by the expiry worker, not
  silently forgotten.
- An EPUB is `unsupported` because the guard has no manifest reader for it. It
  is not published as clean until a person checks it.
