# 0057. Search pages follow a cursor, and the sidebar loads every annotation in the background

**Status:** Accepted

**Date:** 2026-12-29

## Context

The sidebar stopped after 50 pages of a search, so a document with more than about 10 000 annotations was shown in part, without saying so. The most annotated document of the load test has 36 340 (`docs/performance.md`).

Taking the limit away is not enough. Nothing was shown until every page had arrived, and every card was drawn at once. The pages were found by `offset`, which a deletion shifts: the sidebar overlapped them and started again when that happened (ADR 0053), which becomes likelier the longer a load takes.

The options considered:

- **Say that some are left out.** They would still be out of reach.
- **Load older annotations when the reader asks or scrolls.** Their highlights would be missing from the page until then, and a fact could not be linked to an individual not loaded yet.
- **Show the newest page at once and load the rest in the background.** Chosen.

## Decision

- **`GET /x/search` returns `next` when more follows, and takes it as `after`.** It holds the sort, the order, and the last item's time and id, so an addition or deletion moves nothing. The time has Postgres's microseconds. A cursor of another ordering, or one the server did not make, is refused with 400. `total` still counts every match, and `offset` stays for clients that show numbered pages.
- **The sidebar shows the first page, newest first, and opens the event stream at that page's `position`.** It reads the older pages one after another, without a limit, and says how far it has got. A page that fails is asked for again until it succeeds, with the error shown meanwhile. After five failures in a row the document counts as failed, so that nothing waits for it any longer, until a page arrives. A page not answered within 75 seconds counts as failed too. Only when the server refuses the cursor (400), which asking again cannot change, loading that document stops at the error until the event stream has it loaded again.
- **A page never replaces what an event or a write has changed since the first page,** because it may have been read before the change. Only a later version, by its `modified`, does. If the page knew anything else better, the event for that is still to come on the stream. This includes deletions of annotations not loaded yet.
- **When a document is loaded again, what is held stays until all pages have been read,** and then what none of them had is dropped. A load still under way is finished first and the new one follows it. Otherwise an event stream that keeps breaking off, and asks for a reload each time, would never let a large document finish.
- **An annotation is listed under the first shown document that has it.** The server can know the page and a frame as one document, which then share their annotations. Each is asked to highlight them, since the quote may be in only one, and each counts them as saved when suggestions are made or reviewed. When one of them closes, the other keeps them.
- **Until a document is complete, a linked annotation that is not here is shown as still loading,** not as missing from the page. A document whose loading stopped at an error no longer counts as loading, so it does not hold up the others; what it may lack is shown as not loaded, and nothing is said to be missing from the page.
- **The list draws the first 50 cards, and others when they come near the visible part.** Until then it leaves room for them, which assistive technology and the Tab key find as they would the card. A drawn card stays drawn, since it may hold a reply being written. Where the browser has no scroll anchoring, the list keeps what is in view in place itself.
- **The cards are not in a live region.** Drawing them would have a screen reader read them out. Only the messages above the list are, and one of them, not visible, says when annotations arrive from someone else, when the reader's own has been posted, saved or deleted, when their verdict has been given or withdrawn, and when an edit has made it stale.
- **Asking a model for suggestions waits until everything is loaded,** since it links to saved individuals. It fails if they cannot be loaded.
- **Saving a suggestion waits too,** since a duplicate, or the individual it should link to, can be among the oldest. If they cannot be loaded, saving is allowed, with a note that duplicates may not be pointed out.

## Consequences

- This replaces the overlapping pages of ADR 0053. Its other decisions stand.
- Each page still costs the server a pass over the document's readable annotations, for `total`. A large document takes many such requests, one at a time.
- The browser's own search finds only text in cards already drawn.
- A server from before this change ignores `after` and returns no `next`, so a sidebar that reaches one during an upgrade shows only the newest 200 until it is reloaded.

## References

- ADR 0006, ADR 0053
- `apps/api/src/annotations/cursor.ts`, `apps/sidebar/src/stores/annotations.ts`, `apps/sidebar/src/components/AnnotationList.vue`
