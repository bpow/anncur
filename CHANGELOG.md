# Changelog

Changes that matter to clients of the two versioned contracts, the API
(`apps/api/openapi.yaml`) and the text model. See
[CONTRIBUTING.md](CONTRIBUTING.md#versioned-contracts).

## API 0.3.0

- **The event stream (`GET /x/events`) no longer loses events**
  ([ADR 0053](docs/adr/0053-event-stream-without-gaps.md)). Clients must
  allow for three things:
  - An event can arrive more than once. Each carries the annotation as it is
    when sent, so applying it again does no harm.
  - The stream's `id` is only the position to resume from, sent back as
    `Last-Event-ID`. It does not identify the event it comes with, and several
    events can have the same one.
  - An event named `reset` means the server cannot resume from the position
    given, or that its database went back to an earlier state while the stream
    was open. Load the list again, and forget the position from before: the
    event's `id` is the one to go on from, or empty when there is none.
- `GET /x/search` returns `position`. Open the event stream with it as
  `Last-Event-ID` to miss nothing between the search and the stream.
- `GET /x/search` returns `next` when more results follow. Send it as `after`
  to read them: unlike with `offset`, nothing is passed over or repeated when
  annotations are added or deleted meanwhile
  ([ADR 0057](docs/adr/0057-search-cursor-and-background-loading.md)).
- The `text` filter of `GET /x/search` also finds the words inside structured
  bodies, so the same query can return more annotations
  ([ADR 0055](docs/adr/0055-full-text-search-of-structured-bodies.md)).
