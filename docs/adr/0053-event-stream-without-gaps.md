# 0053. Event streams are read from the table, and resume from a position no later event can fall behind

**Status:** Accepted

**Date:** 2026-12-28

## Context

The sidebar loads a page's annotations with a search, then follows `/x/events`. When an event is lost, the list stays out of date with the live dot still green, and nothing corrects it until the page is reloaded.

Today `NOTIFY` carries each event to the server's streams. A stream drops an event whose id is not above the last one it sent, and a client resumes after the last id it received. Tests against a running server lost events in each of these cases:

| Case | What happens |
| --- | --- |
| Transactions commit out of id order | An id is assigned at the insert, not the commit, so the event that commits later can have the lower id. The stream drops it, and a client that resumes has already passed it. With bulk tag edits running beside single writes on one page, 100 to 199 of 900 events were lost. Creates on one document queue behind its row lock and were not affected. |
| The server's listening connection drops | Events are lost until it reconnects, at least a second. The streams stay open, and the next event moves clients past the gap. |
| Something changes between the search and the stream opening | The stream starts at "now", so the change is in neither. The same goes for a connection that drops before its first event. |
| Delivering an event fails, as on a database error | The error is logged and the stream goes on past the event. |
| The database is restored from a backup | Ids start again from a lower number, and a client that resumes gets nothing until they pass its old one. |

From reading the code, a sixth: the client has no timeout, so a connection that dies silently looks open.

The options considered:

- **Reload the list whenever the stream reconnects.** The smallest change, but the first two cases happen while the stream is connected. A deployment would also make every sidebar search at once.
- **Make ids follow commit order**, with a lock from the insert to the commit. Every write would wait for every other, bulk ones included, and the lock can deadlock with the row locks they already take.
- **Store each event's transaction id and resume from a Postgres snapshot.** Exact, but transaction ids mean nothing in another cluster, and our restore procedure loads the dump into a new database.
- **Hold events back until nothing older can commit.** Exact, but one long transaction, even in another database of the cluster, would stop live updates for everyone.
- **Deliver at once, and hold back only the position clients resume from.** Chosen. A long transaction then costs repeated events, not late or lost ones.

## Decision

- **The `annotation_events` table is the source, and `NOTIFY` only says that there is something to read.** Each replica has one reader. It reads the events after its position and hands streams the ones it has not handed them before, whatever their ids. It reads when notified, every second while events are unsettled or a read has failed, and otherwise every 30 seconds. It reads on the connection that listens, so that a dead one is noticed.
- **The position is an event id at or below which no event can still appear.** When a read finds new events, it notes the highest id and its own transaction id (`pg_current_xact_id()`). Once a later read's snapshot has an `xmin` at or above that transaction id, every transaction that could hold a lower event id has ended, that read has seen its events, and the position moves to the noted id. The snapshot's `xmax` cannot be used instead: a transaction still running can have that very id. The rule relies on a transaction writing something before it records an event, as all of ours do. A server that starts looks at every read for ids not yet committed among the last 10 000. If transactions were open then, it goes through the older ones once, when those have ended and before it names its first position.
- **The stream's `id` field is the position**, not the id of the event it comes with. It is sent when the stream opens, with every event and with every keepalive.
- **Delivery is at least once.** A client that resumes gets everything after its position, which can include events it has had. Events of one annotation stay in order, and each carries the annotation as it is now, so applying one again does no harm. A deletion is not sent when the annotation has been restored since.
- **`GET /x/search` returns `position`,** taken before the search runs. The sidebar opens its first stream with it as `Last-Event-ID`, so nothing falls between the two. It reads the pages of a search newest first, so that its limit of 50 pages leaves out the oldest annotations. It overlaps the pages by one annotation and starts again when the next page does not have that one: a deletion on a page already read would otherwise make it pass over another annotation, for which there is no event. Annotations added meanwhile only move the shared one further down the page, and the stream has them. (ADR 0057 replaces the overlap and the limit with a cursor.)
- **A stream that cannot resume says so** with an event named `reset`, when the position asked for is above every id in the table. The client then loads its list again. It does the same when it has no position, which a server that has just started leaves out until it has settled one, and each time a connection ends before it has one.
- **A reader that finds the newest id below one it has read starts over**, tells its streams to reset and ends them. Their clients may show annotations that no longer exist, and their positions lag what they were sent, so resuming would not do. The table never loses events otherwise, so the database was restored, or failed over to a server that lacked the last ones, behind a running server. It also starts over when a new connection leads to a cluster with another system identifier, where ids may not have gone back but transaction ids mean something else, and when ids jump by more than 10 000, which it cannot look for one by one. It looks once per connection, since a connection cannot change clusters, and goes without where the server does not offer or allow it. The `id` of `reset` is the position to go on from, or empty, so that a client forgets the one it had.
- **A stream ends when a delivery or a replay fails**, and the client resumes from its position. Its retry delay goes back to the shortest only once a connection has lasted to a keepalive, so an event that always fails is not retried every second. After three connections in a row that opened and soon ended without moving its position, it loads the list again and goes on from there, so that such an event does not keep the later ones back. Refused connections do not count, or a deployment would make every sidebar search at once.
- **A read that takes over 10 seconds is given up** with its connection, and tried again. Reads run one at a time, so one that never answers would stop every stream while keepalives go on.
- **The client treats 75 seconds of silence as a lost connection.** The server writes a keepalive every 30.

## Consequences

- One rule covers live delivery, reconnection, a lost listening connection and the first load, in place of a separate path for each.
- There is no migration and nothing to add to a restore. Positions are still event ids, so old and new servers and clients can work together during an upgrade. The gaps close for a client once both sides are new.
- Each replica makes a short query for each burst of events, where it made none. In a prototype with 20 concurrent writers it took about 1 ms, and no resume missed an event across 18 667 committed events, 7 517 of which arrived after a higher id.
- An outside client that used `id` to recognise an event must stop doing so. The contract only ever described it as the value to send back, so this is a minor version with a changelog note, which must also say that events can repeat.
- After a restore, a client that stays away until new ids pass its old position is not told to reset, and can miss events. One that was away when the last events were lost, and whose position is below them, resumes and can go on showing an annotation that is gone.
- A reader who loses access to an annotation still sees it until they reload, because the stream skips the event instead of reporting it, as the security review decided (finding 7). The same goes for a sidebar open on a document that is merged away (`docs/document-identity.md`). Neither is a lost event, and this decision does not change them.
- Pending suggestions are still not on the stream (ADR 0037).

## References

- ADR 0004, ADR 0006, ADR 0037, ADR 0050
- `apps/api/src/events/bridge.ts`, `apps/api/src/routes/events.ts`, `apps/sidebar/src/events/subscribe.ts`, `apps/api/openapi.yaml` (`streamEvents`, `searchAnnotations`)
- [PostgreSQL: transaction ID and snapshot functions](https://www.postgresql.org/docs/17/functions-info.html#FUNCTIONS-PG-SNAPSHOT)
