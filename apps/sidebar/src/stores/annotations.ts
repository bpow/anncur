/**
 * The annotations of the documents the guests show (the page, and any
 * frames with documents of their own), loaded from `/x/search` per document
 * and kept current by one event stream each. Writes go through the W3C
 * protocol with the ETag the caller last saw (`If-Match`), so a 412 reaches
 * the UI as a conflict rather than a silent overwrite. What is readable
 * depends on who is asking (ADR 0006), so a change of identity resets the
 * store, and whatever an earlier session's requests and streams bring back
 * afterwards is dropped. The store also holds each annotation's evaluation
 * summary (ADR 0050), which arrives beside search results and on its own
 * event.
 */
import {
  type AclEntry,
  type Annotation,
  type AnnotationInput,
  ApiError,
  type Evaluation,
  type EvaluationInput,
  type EvaluationSummary,
  toProblem,
  unwrap,
  type Problem,
} from '@anncur/api-client';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { annotationUuid, parentIri } from '@anncur/model';
import { withOwnEvaluation } from '@anncur/ui/evaluations';
import { useApi } from '../api/client';
import { subscribeAnnotationEvents, type LiveStatus } from '../events/subscribe';
import type { GuestDocument } from '../guest';

/** What a search found on one document. */
interface Found {
  annotations: Annotation[];
  summaries: Record<string, EvaluationSummary>;
  /** Where to open the document's event stream to miss nothing since (ADR 0053). */
  position: string | undefined;
}

const PAGE = 200;
const MAX_PAGES = 50;
/** How often a search starts again because its pages moved. */
const MAX_RESTARTS = 3;

export interface Versioned {
  annotation: Annotation;
  etag: string | undefined;
}

export type AnnotationEventKind = 'created' | 'updated' | 'deleted' | 'evaluated';

const counted = (s: EvaluationSummary): number =>
  s.current.agree + s.current.disagree + s.stale.agree + s.stale.disagree;

export const useAnnotationsStore = defineStore('annotations', () => {
  /** The documents loaded, in the guests' order (the page first). */
  const documentUris = ref<string[]>([]);
  const items = ref(new Map<string, Annotation>());
  /** Which document each annotation was loaded or received for. */
  const documentOf = ref(new Map<string, string>());
  /** Summaries of the evaluations of annotations that have any, by annotation IRI. */
  const evaluations = ref(new Map<string, EvaluationSummary>());
  /**
   * How many events have reported each annotation's evaluations. A change the summary
   * does not show, such as another reader's comment, still moves this on.
   */
  const evaluationEvents = ref(new Map<string, number>());
  /**
   * How many times the server has said what each annotation's evaluations are, by an event
   * or an answered read. What is worked out here after a write gives way to anything newer.
   */
  const evaluationReports = new Map<string, number>();
  const reportsOf = (iri: string): number => evaluationReports.get(iri) ?? 0;
  /** The latest request for each annotation's evaluations. */
  const evaluationLoads = new Map<string, number>();
  let evaluationLoadCount = 0;
  const loading = ref(false);
  /** Why each document that could not be loaded was not. */
  const problems = ref(new Map<string, Problem>());
  const registeredDocuments = new Set<string>();
  const liveByDocument = ref(new Map<string, LiveStatus>());
  const liveControllers = new Map<string, AbortController>();
  /** The position each document's search returned. */
  const positions = new Map<string, string | undefined>();
  /** The latest search for each document; the answer of an earlier one is dropped. */
  const searches = new Map<string, number>();
  let searchCount = 0;
  let loadGeneration = 0;
  /** Bumped by `resetSession`; work begun under an earlier value is dropped. */
  let session = 0;

  /** The event streams' state: `open` when every document's is, else the least settled. */
  const live = computed<LiveStatus>(() => {
    const states = [...liveByDocument.value.values()];
    if (states.length === 0) return 'closed';
    for (const s of ['closed', 'retrying', 'connecting'] as const) if (states.includes(s)) return s;
    return 'open';
  });
  /** The page's own document, for callers that need one. */
  const documentUri = computed(() => documentUris.value[0]);
  /** The first shown document's that has one. */
  const problem = computed(() => {
    const failed = documentUris.value.find((uri) => problems.value.has(uri));
    return failed === undefined ? undefined : problems.value.get(failed);
  });

  const all = computed(() => [...items.value.values()]);
  const byCreated = (a: Annotation, b: Annotation) =>
    (a.created ?? '').localeCompare(b.created ?? '');
  /** Top-level annotations, newest first. */
  const roots = computed(() =>
    all.value.filter((a) => parentIri(a) === undefined).sort((a, b) => byCreated(b, a)),
  );
  const repliesByParent = computed(() => {
    const map = new Map<string, Annotation[]>();
    for (const a of all.value) {
      const parent = parentIri(a);
      if (parent === undefined) continue;
      const list = map.get(parent) ?? [];
      list.push(a);
      map.set(parent, list);
    }
    for (const list of map.values()) list.sort(byCreated);
    return map;
  });

  function repliesTo(iri: string): Annotation[] {
    return repliesByParent.value.get(iri) ?? [];
  }

  function upsert(annotation: Annotation, uri?: string): void {
    items.value.set(annotation.id, annotation);
    if (uri) documentOf.value.set(annotation.id, uri);
  }

  function remove(iri: string): void {
    items.value.delete(iri);
    documentOf.value.delete(iri);
    evaluations.value.delete(iri);
    evaluationEvents.value.delete(iri);
  }

  function setSummary(iri: string, summary: EvaluationSummary): void {
    if (counted(summary) > 0) evaluations.value.set(iri, summary);
    else evaluations.value.delete(iri);
  }

  /** Top-level annotations of one document, newest first. */
  function rootsOf(uri: string): Annotation[] {
    return roots.value.filter((a) => documentOf.value.get(a.id) === uri);
  }

  /** Everything on a document; undefined when a later search for it has begun meanwhile. */
  async function search(uri: string): Promise<Found | undefined> {
    const started = ++searchCount;
    searches.set(uri, started);
    try {
      for (let restarts = 0; restarts <= MAX_RESTARTS; restarts++) {
        const found = await readPages(uri);
        if (searches.get(uri) !== started) return undefined;
        if (found) return found;
      }
    } catch (err) {
      if (searches.get(uri) !== started) return undefined;
      throw err;
    }
    throw new Error('The annotations kept changing while they were loaded.');
  }

  /**
   * One pass over a document's pages; undefined when one may have been
   * passed over. Newest first, so that `MAX_PAGES` leaves out the oldest.
   * Each page begins with the last annotation of the one before. Those
   * added meanwhile move it further down the page, and the event stream has
   * them. A deletion before it moves it off the page, and would otherwise
   * hide another annotation, for which the event stream has nothing.
   */
  async function readPages(uri: string): Promise<Found | undefined> {
    const annotations: Annotation[] = [];
    const summaries: Record<string, EvaluationSummary> = {};
    let position: string | undefined;
    let offset = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const last = annotations.at(-1);
      const results = unwrap(
        await useApi().GET('/x/search', {
          params: { query: { uri, limit: PAGE, offset, sort: 'created', order: 'desc' } },
        }),
      );
      const seen = last ? results.items.findIndex((a) => a.id === last.id) : -1;
      if (last && seen === -1) return undefined;
      // The first page's: a change while the others are read is after it.
      if (page === 0) position = results.position;
      annotations.push(...results.items.slice(seen + 1));
      Object.assign(summaries, results.evaluations);
      // A page can be short, or bring nothing, without being the last: those deleted while it
      // was read are left out.
      if (offset + PAGE >= results.total) break;
      if (results.items.length <= (last ? 1 : 0)) return undefined;
      offset += results.items.length - 1;
    }
    return { annotations, summaries, position };
  }

  /**
   * Forgets everything loaded or subscribed to for the previous identity:
   * its event streams are aborted, its annotations cleared, and its
   * searches and writes still in flight are dropped when they return.
   */
  function resetSession(): void {
    session++;
    stopLive();
    documentUris.value = [];
    items.value = new Map();
    documentOf.value = new Map();
    evaluations.value = new Map();
    evaluationEvents.value = new Map();
    evaluationReports.clear();
    problems.value = new Map();
    positions.clear();
    searches.clear();
  }

  /** Puts what a search found on a document in place of what is held for it. */
  function replace(uri: string, { annotations, summaries, position }: Found): void {
    const next = new Map(items.value);
    const nextDocumentOf = new Map(documentOf.value);
    const nextEvaluations = new Map(evaluations.value);
    for (const [iri, known] of nextDocumentOf) {
      if (known === uri) {
        next.delete(iri);
        nextDocumentOf.delete(iri);
        nextEvaluations.delete(iri);
      }
    }
    for (const a of annotations) {
      next.set(a.id, a);
      nextDocumentOf.set(a.id, uri);
      const summary = summaries[a.id];
      if (summary) nextEvaluations.set(a.id, summary);
    }
    items.value = next;
    documentOf.value = nextDocumentOf;
    evaluations.value = nextEvaluations;
    positions.set(uri, position);
    problems.value.delete(uri);
  }

  /**
   * Makes the store hold these documents' annotations: documents no longer
   * shown are dropped, new ones loaded, the rest kept. Documents in
   * `register` are registered before their first search, so that a page
   * opened at a new URL finds its document by DOI or canonical link
   * (ADR 0040). Resolves to false when the session was reset meanwhile and
   * the results were dropped.
   */
  async function load(
    uris: string[],
    options: { register?: readonly GuestDocument[] } = {},
  ): Promise<boolean> {
    const wanted = new Set(uris);
    const previous = new Set(documentUris.value);
    documentUris.value = [...uris];
    for (const [iri, uri] of [...documentOf.value]) if (!wanted.has(uri)) remove(iri);
    for (const uri of previous) {
      if (wanted.has(uri)) continue;
      positions.delete(uri);
      problems.value.delete(uri);
      stopFollowing(uri);
    }
    const toLoad = uris.filter((uri) => !previous.has(uri));
    if (toLoad.length === 0) return true;
    const started = session;
    const generation = ++loadGeneration;
    loading.value = true;
    try {
      const results = await Promise.all(
        toLoad.map(async (uri) => {
          const doc = options.register?.find((d) => d.uri === uri);
          if (doc && doc.links.some((l) => l.relation !== 'self')) {
            // Without it the page still finds what its URL alone finds.
            await ensureDocument(doc).catch(() => undefined);
          }
          try {
            return { uri, found: await search(uri) };
          } catch (err) {
            return { uri, failure: toProblem(err) };
          }
        }),
      );
      if (started !== session) return false;
      // Loads overlap when frames connect one after another; each merges
      // what is still shown by the time it finishes.
      const shown = new Set(documentUris.value);
      for (const { uri, found, failure } of results) {
        if (!shown.has(uri)) continue;
        if (found) replace(uri, found);
        else if (failure) problems.value.set(uri, failure);
      }
    } finally {
      if (generation === loadGeneration) loading.value = false;
    }
    return true;
  }

  /** Tells the server the page's identifiers once per document (docs/document-identity.md). */
  async function ensureDocument(doc: GuestDocument): Promise<void> {
    if (registeredDocuments.has(doc.uri)) return;
    unwrap(
      await useApi().POST('/x/documents', {
        body: {
          uri: doc.uri,
          ...(doc.title ? { title: doc.title } : {}),
          links: doc.links.map(({ uri, relation }) => ({ uri, relation })),
        },
      }),
    );
    registeredDocuments.add(doc.uri);
  }

  /** Creates an annotation of the document `uri`, which the reader may have left since writing it. */
  async function create(
    input: AnnotationInput,
    uri: string | undefined = documentUri.value,
  ): Promise<Versioned> {
    const started = session;
    const result = await useApi().POST('/annotations/', { body: input });
    const annotation = unwrap(result);
    if (started === session && uri !== undefined && documentUris.value.includes(uri)) {
      upsert(annotation, uri);
    }
    return { annotation, etag: result.response.headers.get('etag') ?? undefined };
  }

  /** The current representation and its ETag, for an edit or delete about to start. */
  async function fetch(iri: string): Promise<Versioned> {
    const started = session;
    const result = await useApi().GET('/annotations/{id}', {
      params: { path: { id: annotationUuid(iri) } },
    });
    const annotation = unwrap(result);
    // Not if its page has closed meanwhile, which took it out of the list.
    if (started === session && items.value.has(iri)) upsert(annotation);
    return { annotation, etag: result.response.headers.get('etag') ?? undefined };
  }

  async function update(iri: string, input: AnnotationInput, etag: string): Promise<Versioned> {
    const started = session;
    const result = await useApi().PUT('/annotations/{id}', {
      params: { path: { id: annotationUuid(iri) }, header: { 'If-Match': etag } },
      body: input,
    });
    const annotation = unwrap(result);
    if (started === session && items.value.has(iri)) {
      upsert(annotation);
      refreshStale(iri);
    }
    return { annotation, etag: result.response.headers.get('etag') ?? undefined };
  }

  /** The summary of an annotation's evaluations, if anyone has evaluated it. */
  function evaluationsOf(iri: string): EvaluationSummary | undefined {
    return evaluations.value.get(iri);
  }

  /** Everyone's evaluations of an annotation; the summary held is brought up to date with them. */
  async function loadEvaluations(iri: string): Promise<Evaluation[]> {
    const started = session;
    const load = ++evaluationLoadCount;
    evaluationLoads.set(iri, load);
    const events = evaluationEvents.value.get(iri) ?? 0;
    const list = unwrap(
      await useApi().GET('/x/annotations/{id}/evaluations', {
        params: { path: { id: annotationUuid(iri) } },
      }),
    );
    // A later load, or an event that arrived meanwhile, knows better than this answer.
    const superseded =
      evaluationLoads.get(iri) !== load || (evaluationEvents.value.get(iri) ?? 0) !== events;
    if (started === session && items.value.has(iri) && !superseded) {
      setSummary(iri, list.summary);
      evaluationReports.set(iri, reportsOf(iri) + 1);
    }
    return list.items;
  }

  /**
   * Makes or replaces the signed-in user's evaluation of the annotation as held. When it has
   * changed since, the server refuses, and the card is brought up to date for the reader to review.
   */
  async function evaluate(iri: string, input: EvaluationInput): Promise<void> {
    const started = session;
    const reports = reportsOf(iri);
    const modified = items.value.get(iri)?.modified;
    const result = await useApi().PUT('/x/annotations/{id}/evaluations/mine', {
      params: { path: { id: annotationUuid(iri) } },
      body: { ...input, ...(modified ? { annotationModified: modified } : {}) },
    });
    if (result.response.status === 409) {
      await Promise.all([fetch(iri), loadEvaluations(iri)]).catch(() => undefined);
    }
    const saved = unwrap(result);
    await loadEvaluations(iri).catch(() => {
      if (started === session) setMine(iri, saved, reports);
    });
  }

  async function withdrawEvaluation(iri: string): Promise<void> {
    const started = session;
    const reports = reportsOf(iri);
    unwrap(
      await useApi().DELETE('/x/annotations/{id}/evaluations/mine', {
        params: { path: { id: annotationUuid(iri) } },
      }),
    );
    await loadEvaluations(iri).catch(() => {
      if (started === session) setMine(iri, undefined, reports);
    });
  }

  /**
   * Puts the reader's saved or withdrawn verdict into the summary held, for when the reload
   * after the write fails: the write is done, and the card should say so. `reports` is how
   * many times the server had reported the evaluations when the write began. If it has since,
   * by an event or another read, that is kept: it is at least as new as the write's answer,
   * which can already be out of date, as when an edit has made the saved verdict stale.
   */
  function setMine(iri: string, mine: Evaluation | undefined, reports: number): void {
    if (!items.value.has(iri) || reportsOf(iri) !== reports) return;
    setSummary(iri, withOwnEvaluation(evaluations.value.get(iri), mine));
  }

  /**
   * After the reader's own edit, which makes evaluations stale, the counts held are asked
   * for again, in case the event that would bring them does not arrive.
   */
  function refreshStale(iri: string): void {
    const summary = evaluations.value.get(iri);
    if (!summary || summary.current.agree + summary.current.disagree === 0) return;
    void loadEvaluations(iri).catch(() => undefined);
  }

  /**
   * Replaces the ACL of an annotation just created, then refetches it so that
   * its `public` flag, which decides which pages see it (ADR 0025), is current.
   */
  async function share(iri: string, acl: AclEntry[]): Promise<void> {
    const started = session;
    try {
      unwrap(
        await useApi().PUT('/x/annotations/{id}/acl', {
          params: { path: { id: annotationUuid(iri) } },
          body: acl.map((e) => ({ principal: e.principal.id, permission: e.permission })),
        }),
      );
    } catch (err) {
      const problem = toProblem(err);
      throw new ApiError({ ...problem, title: `Saved, but not shared: ${problem.title}` });
    }
    // Not one of a page the reader has left (`create`): reading it again would put it in the list.
    if (started === session && items.value.has(iri)) await fetch(iri);
  }

  async function aclOf(iri: string): Promise<AclEntry[]> {
    return unwrap(
      await useApi().GET('/x/annotations/{id}/acl', {
        params: { path: { id: annotationUuid(iri) } },
      }),
    );
  }

  async function destroy(iri: string, etag: string): Promise<void> {
    unwrap(
      await useApi().DELETE('/annotations/{id}', {
        params: { path: { id: annotationUuid(iri) }, header: { 'If-Match': etag } },
      }),
    );
    remove(iri);
  }

  /**
   * Merges one event from a document's stream. Updates for annotations not
   * yet seen are additions, attributed to that document.
   */
  function applyEvent(
    kind: AnnotationEventKind,
    id: string,
    annotation?: Annotation,
    uri = documentUri.value,
    summary?: EvaluationSummary,
  ): void {
    if (kind === 'deleted') {
      for (const iri of items.value.keys()) {
        if (annotationUuid(iri) === id) remove(iri);
      }
    } else if (annotation) {
      upsert(annotation, documentOf.value.get(annotation.id) ?? uri);
      // Updates carry the summary as well: an edit makes evaluations stale, and sharing,
      // restoring or a transfer can show this reader evaluations they did not have.
      if (summary) {
        setSummary(annotation.id, summary);
        reported(annotation.id);
      }
    }
  }

  /** Loads a document again whose stream cannot say what it missed; returns where to go on from. */
  async function reload(uri: string, signal: AbortSignal): Promise<string | undefined> {
    let found: Found | undefined;
    try {
      found = await search(uri);
    } catch (err) {
      if (!signal.aborted) problems.value.set(uri, toProblem(err));
      throw err;
    }
    if (signal.aborted) return undefined;
    // A later search is under way, whose answer replaces this one's.
    if (!found) throw new Error('superseded');
    replace(uri, found);
    for (const { id } of found.annotations) reported(id);
    return found.position;
  }

  /** Notes that the server has said anew what an annotation's evaluations are. */
  function reported(iri: string): void {
    evaluationReports.set(iri, reportsOf(iri) + 1);
    evaluationEvents.value.set(iri, (evaluationEvents.value.get(iri) ?? 0) + 1);
  }

  function stopFollowing(uri: string): void {
    liveControllers.get(uri)?.abort();
    liveControllers.delete(uri);
    liveByDocument.value.delete(uri);
  }

  /**
   * Follows these documents' event streams, one each, until `stopLive()` or
   * a `load` without them. A load that others overtook may name documents
   * no longer shown; those are left alone.
   */
  function startLive(uris: string[]): void {
    for (const uri of uris) {
      if (liveControllers.has(uri) || !documentUris.value.includes(uri)) continue;
      const controller = new AbortController();
      liveControllers.set(uri, controller);
      liveByDocument.value.set(uri, 'connecting');
      void subscribeAnnotationEvents({
        uri,
        position: positions.get(uri),
        reload: () => reload(uri, controller.signal),
        signal: controller.signal,
        onStatus: (status) => {
          if (liveControllers.get(uri) === controller) liveByDocument.value.set(uri, status);
        },
        onEvent: (event) => {
          if (liveControllers.get(uri) !== controller) return;
          applyEvent(event.kind, event.id, event.annotation, uri, event.evaluations);
        },
      });
    }
  }

  function stopLive(): void {
    for (const controller of liveControllers.values()) controller.abort();
    liveControllers.clear();
    liveByDocument.value = new Map();
  }

  return {
    live,
    startLive,
    stopLive,
    resetSession,
    documentUri,
    documentUris,
    documentOf,
    items,
    loading,
    problem,
    all,
    roots,
    rootsOf,
    repliesTo,
    load,
    ensureDocument,
    create,
    fetch,
    update,
    share,
    aclOf,
    evaluations,
    evaluationEvents,
    evaluationsOf,
    loadEvaluations,
    evaluate,
    withdrawEvaluation,
    destroy,
    applyEvent,
    upsert,
    remove,
  };
});
