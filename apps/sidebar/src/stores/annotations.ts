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
  type Verdict,
  toProblem,
  unwrap,
  type Problem,
} from '@anncur/api-client';
import { until } from '@vueuse/core';
import { defineStore } from 'pinia';
import { computed, ref, shallowRef, type ComputedRef } from 'vue';
import { annotationUuid, parentIri, type AnnotationLink } from '@anncur/model';
import { withOwnEvaluation } from '@anncur/ui/evaluations';
import { useApi } from '../api/client';
import { pause, subscribeAnnotationEvents, type LiveStatus } from '../events/subscribe';
import type { GuestDocument } from '../guest';
import { linkLabels } from '../profiles/links';

/** One page of what a search finds on a document. */
interface Page {
  annotations: Annotation[];
  summaries: Record<string, EvaluationSummary>;
  total: number;
  /** Where the next page starts; undefined on the last one. */
  next: string | undefined;
  /** Where to open the document's event stream to miss nothing since (ADR 0053). */
  position: string | undefined;
}

/** One reading of all a document's pages, begun when its first page was shown. */
interface Pass {
  /** Where its next page starts; undefined when all have been read. */
  next: string | undefined;
  found: Set<string>;
  /**
   * The annotations (by UUID) that events, writes or a later first page have changed since it
   * began, as they were left; undefined for one deleted. A page can have been read before the
   * change, so it replaces them only with a later version; anything else that it knows better,
   * the event stream still brings.
   * They are kept here because a frame that closes takes its annotations out of the list,
   * including those this document has too.
   */
  changed: Map<string, Annotation | undefined>;
  /** The evaluations that have changed since, likewise. */
  evaluated: Map<string, EvaluationSummary | undefined>;
}

/** The loading of one document, for as long as it is shown. */
interface Loading {
  controller: AbortController;
  /**
   * The pass under way, and the one to follow when the document had to be loaded again
   * meanwhile. The first is not cut short: reloads can come faster than a large document loads.
   */
  passes: Pass[];
  /** Whether a first page has been shown. */
  shown: boolean;
  /** When the last annotation of the latest first page was created. */
  oldest: string | undefined;
}

const PAGE = 200;
const RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;
/** How many times in a row a page may fail before its document no longer counts as loading. */
const MAX_FAILURES = 5;

/** A page not answered by then is asked for again. */
const PAGE_TIMEOUT_MS = 75_000;

/**
 * Whether asking again can help: not when the server refuses the cursor. Any other refusal can
 * come from a proxy, or pass, as while a server is replaced.
 */
const canRetry = ({ status }: Problem): boolean => status !== 400;

/** Whether `a` is a later version than `b`. */
const isLater = (a: Annotation, b: Annotation | undefined): boolean =>
  (a.modified ?? '') > (b?.modified ?? '');

export type LoadState = 'loading' | 'complete' | 'failed';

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
  /** The document each annotation is listed under. Others may have it too: see `documentsWith`. */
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
  const loadings = new Map<string, Loading>();
  /**
   * The annotations (by IRI) each document has, of those in the list. Addresses the server knows
   * as one document share theirs, and those of a frame that closes stay if the page has them too.
   */
  const heldBy = ref(new Map<string, Set<string>>());
  /** The documents of which some annotations have never been loaded yet. */
  const incomplete = ref(new Set<string>());
  /** Why loading a document has stopped, or keeps failing, until it goes on. */
  const failed = ref(new Map<string, Problem>());
  /** How far the pass under way for each document has got. */
  const progress = ref(new Map<string, { loaded: number; total: number }>());
  /** Annotations whose cards the list draws rather than leaves room for (ADR 0057). */
  const drawn = ref(new Set<string>());
  /** The latest annotation that an event stream added to the list. */
  const arrived = shallowRef<Annotation>();
  /** The latest annotation whose edit, by an event stream, made the reader's own verdict stale. */
  const outdated = shallowRef<{ annotation: Annotation; verdict: Verdict }>();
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
    const uri = documentUris.value.find((uri) => problems.value.has(uri));
    return uri === undefined ? undefined : problems.value.get(uri);
  });

  const all = computed(() => [...items.value.values()]);
  const byCreated = (a: Annotation, b: Annotation) => {
    const [x, y] = [a.created ?? '', b.created ?? ''];
    return x < y ? -1 : x > y ? 1 : 0;
  };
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

  /** How far loading the older annotations has got; undefined when all are here. */
  const loadingOlder = computed(() => {
    const parts = [...incomplete.value].flatMap((uri) => progress.value.get(uri) ?? []);
    if (parts.length === 0) return undefined;
    return {
      loaded: parts.reduce((sum, p) => sum + p.loaded, 0),
      total: parts.reduce((sum, p) => sum + p.total, 0),
    };
  });
  /**
   * That of all documents together. Only when it is `complete` is an annotation that is not held
   * known not to be on the page.
   */
  const loadState = computed<LoadState>(() => {
    const states = [...incomplete.value].map(loadStateOf);
    if (states.includes('loading')) return 'loading';
    return states.length ? 'failed' : 'complete';
  });

  /** Whether all of a document's annotations are here, still to come, or held up by an error. */
  function loadStateOf(uri: string): LoadState {
    if (!incomplete.value.has(uri)) return 'complete';
    return failed.value.has(uri) ? 'failed' : 'loading';
  }

  /** Resolves when every annotation of a document has been loaded; rejects when that fails. */
  async function allLoaded(uri: string): Promise<void> {
    const outcome = await until(() =>
      incomplete.value.has(uri) ? failed.value.get(uri) : 'complete',
    ).toMatch((o): o is Problem | 'complete' => o !== undefined);
    if (outcome !== 'complete') throw new ApiError(outcome);
  }

  function fail(uri: string, problem: Problem): void {
    problems.value.set(uri, problem);
    failed.value.set(uri, problem);
    progress.value.delete(uri);
  }

  /** Every pass under way or to follow. */
  const passes = (): Pass[] => [...loadings.values()].flatMap((loading) => loading.passes);

  /** Notes what an annotation has become, or without one that it was deleted. */
  function noteChange(uuid: string, annotation?: Annotation): void {
    for (const { changed } of passes()) changed.set(uuid, annotation);
  }

  function upsert(annotation: Annotation, uri?: string): void {
    noteChange(annotationUuid(annotation.id), annotation);
    items.value.set(annotation.id, annotation);
    if (!uri) return;
    documentOf.value.set(annotation.id, uri);
    heldBy.value.get(uri)?.add(annotation.id);
  }

  /** Puts in what a request answered, unless an event has brought a later version meanwhile. */
  function accept(annotation: Annotation): void {
    const held = items.value.get(annotation.id);
    if (!held || !isLater(held, annotation)) upsert(annotation);
  }

  /**
   * For an annotation that its document no longer has: another one shown that has it takes it
   * over, or it goes.
   */
  function release(iri: string): void {
    const next = documentUris.value.find((uri) => heldBy.value.get(uri)?.has(iri));
    if (next === undefined) remove(iri);
    else documentOf.value.set(iri, next);
  }

  /** Takes an annotation out of the list, which does not say that it was deleted. */
  function remove(iri: string): void {
    for (const held of heldBy.value.values()) held.delete(iri);
    drawn.value.delete(iri);
    items.value.delete(iri);
    documentOf.value.delete(iri);
    evaluations.value.delete(iri);
    evaluationEvents.value.delete(iri);
  }

  function setSummary(iri: string, summary: EvaluationSummary): void {
    for (const { evaluated } of passes()) evaluated.set(annotationUuid(iri), summary);
    if (counted(summary) > 0) evaluations.value.set(iri, summary);
    else evaluations.value.delete(iri);
  }

  /** The top-level annotations listed under a document, newest first; each is under one only. */
  function rootsOf(uri: string): Annotation[] {
    return roots.value.filter((a) => documentOf.value.get(a.id) === uri);
  }

  /** Every shown document that has an annotation, the one it is listed under included. */
  function documentsWith(iri: string): string[] {
    const listed = documentOf.value.get(iri);
    const others = documentUris.value.filter(
      (uri) => uri !== listed && heldBy.value.get(uri)?.has(iri),
    );
    return listed === undefined ? others : [listed, ...others];
  }

  /** All top-level annotations a document has, those listed under another included. */
  function savedOn(uri: string): Annotation[] {
    return roots.value.filter((a) => documentsWith(a.id).includes(uri));
  }

  const labels = new Map<string, ComputedRef<ReadonlyMap<string, string>>>();
  /**
   * The labels of all annotations that `link` may name, by IRI. Kept until the list changes:
   * every card that shows a link asks, and there can be tens of thousands of annotations.
   */
  function labelsFor(link: AnnotationLink): ReadonlyMap<string, string> {
    const key = JSON.stringify([link.profile, link.label]);
    const known = labels.get(key) ?? computed(() => linkLabels(all.value, link));
    labels.set(key, known);
    return known.value;
  }

  async function readPage(uri: string, signal: AbortSignal, after?: string): Promise<Page> {
    // Not `AbortSignal.any`, which Safari has only from 17.4.
    const request = new AbortController();
    const abort = (): void => request.abort(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort);
    const timer = setTimeout(
      () => request.abort(new DOMException('The server did not answer in time.', 'TimeoutError')),
      PAGE_TIMEOUT_MS,
    );
    try {
      const results = unwrap(
        await useApi().GET('/x/search', {
          params: { query: { uri, limit: PAGE, ...(after === undefined ? {} : { after }) } },
          signal: request.signal,
        }),
      );
      return {
        annotations: results.items,
        summaries: results.evaluations ?? {},
        total: results.total,
        next: results.next,
        position: results.position,
      };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }

  function beginLoading(uri: string): Loading {
    const loading: Loading = {
      controller: new AbortController(),
      passes: [],
      shown: false,
      oldest: undefined,
    };
    loadings.set(uri, loading);
    heldBy.value.set(uri, new Set());
    incomplete.value.add(uri);
    return loading;
  }

  function endLoading(uri: string): void {
    loadings.get(uri)?.controller.abort();
    loadings.delete(uri);
    heldBy.value.delete(uri);
    incomplete.value.delete(uri);
    failed.value.delete(uri);
    progress.value.delete(uri);
  }

  /**
   * Shows a document's first page, and loads the older ones in the
   * background (ADR 0057). What was held before stays until a whole pass
   * has not found it.
   */
  function show(uri: string, loading: Loading, first: Page): void {
    loading.shown = true;
    loading.oldest = first.annotations.at(-1)?.created;
    positions.set(uri, first.position);
    const [running] = loading.passes;
    // While the pass under way keeps failing, older annotations are still missing.
    const failure = running && failed.value.get(uri);
    if (failure) problems.value.set(uri, failure);
    else problems.value.delete(uri);
    for (const a of first.annotations) {
      running?.changed.set(annotationUuid(a.id), a);
      running?.evaluated.set(annotationUuid(a.id), first.summaries[a.id]);
    }
    const pass: Pass = {
      next: first.next,
      found: new Set(),
      changed: new Map(),
      evaluated: new Map(),
    };
    merge(uri, pass, [first]);
    if (running) {
      loading.passes = [running, pass];
      return;
    }
    loading.passes = [pass];
    progress.value.set(uri, { loaded: pass.found.size, total: first.total });
    void loadOlder(uri, loading);
  }

  function merge(uri: string, { found, changed, evaluated }: Pass, pages: Page[]): void {
    const order = documentUris.value;
    for (const { annotations, summaries } of pages) {
      for (const a of annotations) {
        const uuid = annotationUuid(a.id);
        found.add(a.id);
        const held = items.value.has(a.id);
        const noted = changed.get(uuid);
        // Deleted since.
        if (!noted && changed.has(uuid)) continue;
        // What was noted can be the answer to a request made before the page was read.
        items.value.set(a.id, noted && !isLater(a, noted) ? noted : a);
        heldBy.value.get(uri)?.add(a.id);
        // Of several documents that have it, the first shown keeps it, whichever loads last.
        const known = documentOf.value.get(a.id);
        if (known === undefined || order.indexOf(uri) < order.indexOf(known)) {
          documentOf.value.set(a.id, uri);
        }
        // Reading or editing an annotation does not bring its evaluations; the page does.
        if (held && evaluated.has(uuid)) continue;
        const summary = evaluated.has(uuid) ? evaluated.get(uuid) : summaries[a.id];
        if (summary && counted(summary) > 0) evaluations.value.set(a.id, summary);
        else evaluations.value.delete(a.id);
        if (held) reported(a.id);
      }
    }
  }

  async function loadOlder(uri: string, loading: Loading): Promise<void> {
    const { signal } = loading.controller;
    for (let pass = loading.passes[0]; pass; pass = loading.passes[0]) {
      if (failed.value.delete(uri)) problems.value.delete(uri);
      const problem = await readPass(uri, signal, pass);
      if (signal.aborted) return;
      loading.passes.shift();
      if (!problem) finish(uri, pass);
      else if (loading.passes.length === 0) fail(uri, problem);
      // The one that follows reads the document from its start again.
      else problems.value.delete(uri);
    }
  }

  /**
   * Reads the rest of a pass, until the document has gone from the page or the server refuses
   * a page for good; resolves to the problem then. A page that keeps failing is asked for
   * without end, but after a while the document counts as failed, so that nothing waits for it.
   */
  async function readPass(
    uri: string,
    signal: AbortSignal,
    pass: Pass,
  ): Promise<Problem | undefined> {
    let delay = RETRY_MS;
    let pages: Page[] = [];
    let waiting = 0;
    let failures = 0;
    while (pass.next !== undefined) {
      let page: Page;
      try {
        page = await readPage(uri, signal, pass.next);
      } catch (err) {
        if (signal.aborted) return undefined;
        const problem = toProblem(err);
        if (!canRetry(problem)) {
          merge(uri, pass, pages);
          return problem;
        }
        if (++failures < MAX_FAILURES) problems.value.set(uri, problem);
        else {
          merge(uri, pass, pages);
          pages = [];
          waiting = 0;
          fail(uri, problem);
        }
        await pause(delay, signal);
        if (signal.aborted) return undefined;
        delay = Math.min(delay * 2, MAX_RETRY_MS);
        continue;
      }
      if (signal.aborted) return undefined;
      if (failures > 0) {
        problems.value.delete(uri);
        failed.value.delete(uri);
      }
      failures = 0;
      delay = RETRY_MS;
      pass.next = page.next;
      pages.push(page);
      waiting += page.annotations.length;
      progress.value.set(uri, { loaded: pass.found.size + waiting, total: page.total });
      // Each merge sorts the list and compares every highlight again. Growing by a tenth at a
      // time keeps their number small on a document with tens of thousands of annotations.
      if (pass.next === undefined || waiting >= pass.found.size / 10) {
        merge(uri, pass, pages);
        pages = [];
        waiting = 0;
      }
    }
    return undefined;
  }

  /** Drops what was held for a document and is no longer there, once all of it has been read. */
  function finish(uri: string, { found, changed }: Pass): void {
    const isGone = (iri: string) => !found.has(iri) && !changed.has(annotationUuid(iri));
    const held = heldBy.value.get(uri);
    for (const iri of [...(held ?? [])]) if (isGone(iri)) held?.delete(iri);
    for (const [iri, known] of [...documentOf.value]) {
      if (known === uri && isGone(iri)) release(iri);
    }
    incomplete.value.delete(uri);
    progress.value.delete(uri);
  }

  /** Has the list draw an annotation's card, however far down it is. */
  function draw(iri: string): void {
    drawn.value.add(iri);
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
    for (const uri of [...loadings.keys()]) endLoading(uri);
    drawn.value = new Set();
    arrived.value = undefined;
    outdated.value = undefined;
  }

  /**
   * Makes the store hold these documents' annotations: documents no longer
   * shown are dropped, new ones loaded, the rest kept. Documents in
   * `register` are registered before their first search, so that a page
   * opened at a new URL finds its document by DOI or canonical link
   * (ADR 0040). Resolves when the newest annotations of each are here, with
   * older ones still loading, and to false when the session was reset meanwhile and
   * the results were dropped.
   */
  async function load(
    uris: string[],
    options: { register?: readonly GuestDocument[] } = {},
  ): Promise<boolean> {
    const wanted = new Set(uris);
    const previous = new Set(documentUris.value);
    documentUris.value = [...uris];
    for (const uri of previous) {
      if (wanted.has(uri)) continue;
      positions.delete(uri);
      problems.value.delete(uri);
      endLoading(uri);
      stopFollowing(uri);
    }
    for (const [iri, uri] of [...documentOf.value]) if (!wanted.has(uri)) release(iri);
    const toLoad = uris.filter((uri) => !previous.has(uri));
    if (toLoad.length === 0) return true;
    const started = session;
    const generation = ++loadGeneration;
    loading.value = true;
    try {
      const results = await Promise.all(
        toLoad.map(async (uri) => {
          const loading = beginLoading(uri);
          const { signal } = loading.controller;
          const doc = options.register?.find((d) => d.uri === uri);
          if (doc && doc.links.some((l) => l.relation !== 'self')) {
            // Without it the page still finds what its URL alone finds.
            await ensureDocument(doc).catch(() => undefined);
          }
          try {
            // Registering can outlast the session, or the document's place on the page.
            if (signal.aborted) return { uri, loading };
            return { uri, loading, first: await readPage(uri, signal) };
          } catch (err) {
            return { uri, loading, failure: toProblem(err) };
          }
        }),
      );
      if (started !== session) return false;
      // Loads overlap when frames connect one after another; each merges
      // what is still shown by the time it finishes.
      for (const { uri, loading, first, failure } of results) {
        if (loading.controller.signal.aborted) continue;
        if (first) show(uri, loading, first);
        else if (failure) fail(uri, failure);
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
    if (started === session && items.value.has(iri)) accept(annotation);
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
      accept(annotation);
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
    noteChange(annotationUuid(iri));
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
      noteChange(id);
      for (const iri of items.value.keys()) {
        if (annotationUuid(iri) === id) remove(iri);
      }
    } else if (annotation) {
      const loading = uri === undefined ? undefined : loadings.get(uri);
      // An event can repeat, and one's own annotation is usually here before its event. Others
      // first hear of one when it is shared, as an update. While older ones are still to come,
      // an update can also be of one of those, which is no newer than the first page.
      const oldest = uri && loadStateOf(uri) !== 'complete' ? loading?.oldest : undefined;
      const isNew =
        kind !== 'evaluated' &&
        !items.value.has(annotation.id) &&
        (oldest === undefined || (annotation.created ?? '') > oldest);
      upsert(annotation, documentOf.value.get(annotation.id) ?? uri);
      if (uri !== undefined) heldBy.value.get(uri)?.add(annotation.id);
      // Updates carry the summary as well: an edit makes evaluations stale, and sharing,
      // restoring or a transfer can show this reader evaluations they did not have.
      if (summary) {
        const before = evaluations.value.get(annotation.id)?.mine;
        setSummary(annotation.id, summary);
        reported(annotation.id);
        if (before && !before.stale && summary.mine?.stale) {
          outdated.value = { annotation, verdict: before.verdict };
        }
      }
      if (isNew) arrived.value = annotation;
    }
  }

  /** Loads a document again whose stream cannot say what it missed; returns where to go on from. */
  async function reload(uri: string, signal: AbortSignal): Promise<string | undefined> {
    const loading = loadings.get(uri);
    if (!loading) return undefined;
    let first: Page;
    try {
      first = await readPage(uri, loading.controller.signal);
    } catch (err) {
      if (!signal.aborted) problems.value.set(uri, toProblem(err));
      throw err;
    }
    if (signal.aborted) return undefined;
    show(uri, loading, first);
    return first.position;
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
   * no longer shown, and one that overtook others some whose first page is
   * still to come. Both are left alone: without a position the stream would
   * have the document read twice, and the load that brings the page follows it.
   */
  function startLive(uris: string[]): void {
    for (const uri of uris) {
      if (liveControllers.has(uri) || !documentUris.value.includes(uri)) continue;
      if (!loadings.get(uri)?.shown && !failed.value.has(uri)) continue;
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
    loadingOlder,
    loadState,
    loadStateOf,
    allLoaded,
    drawn,
    draw,
    arrived,
    outdated,
    problem,
    all,
    roots,
    rootsOf,
    documentsWith,
    savedOn,
    labelsFor,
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
