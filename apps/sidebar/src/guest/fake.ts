/**
 * A guest for development and tests. It has no page: the document comes
 * from the `uri` query parameter or a setter, selections are typed into the
 * dev panel, everything it is asked to anchor anchors, and focus and scroll
 * calls are logged so a developer can see the sidebar's side of the
 * conversation.
 */
import type { AnchoringState, GuestScopeText } from '@anncur/model';
import { computed, ref, shallowReadonly, shallowRef, type Ref } from 'vue';
import { createSessionConsent, foreignSources, originKey } from './disclosure';
import type { AnchorRequest, DocumentSelection, Guest, GuestDocument, Withheld } from './types';

export interface FakeGuestOptions {
  document?: GuestDocument;
  /** What `requestText` answers; without it the fake reports no text. */
  text?: GuestScopeText[];
}

export interface FakeGuest extends Guest {
  readonly log: Readonly<Ref<readonly string[]>>;
  setDocument(uri: string, title?: string): void;
  /** Pretends the user selected `quote` in the page. */
  select(quote: string, context?: { prefix?: string; suffix?: string }): void;
  /** Overrides the result the next `anchor()` reports for an annotation. */
  setAnchoringResult(id: string, state: AnchoringState): void;
  /** Sets what `requestText` answers for the document; undefined reports none. */
  setText(scopes: GuestScopeText[] | undefined): void;
  /** Pretends the user hovered or clicked highlights in the page. */
  hover(ids: string[]): void;
  activate(ids: string[]): void;
}

export const DEFAULT_DOCUMENT_URI = 'https://example.test/sample-document';

export function documentFromLocation(search = window.location.search): GuestDocument {
  const uri = new URLSearchParams(search).get('uri') || DEFAULT_DOCUMENT_URI;
  return { uri, links: [{ uri, relation: 'self' }] };
}

export function createFakeGuest(options: FakeGuestOptions = {}): FakeGuest {
  const document = shallowRef<GuestDocument | undefined>(options.document);
  const documents = computed(() => (document.value ? [document.value] : []));
  const selection = shallowRef<DocumentSelection>();
  const anchoring = shallowRef<ReadonlyMap<string, AnchoringState>>(new Map());
  const hovered = shallowRef<readonly string[]>([]);
  const log = ref<string[]>([]);
  const overrides = new Map<string, AnchoringState>();
  // The same rule as for a real page (ADR 0025), with the document's origin as the page's.
  const withheld = shallowRef<ReadonlyMap<string, Withheld>>(new Map());
  const disclosures = computed(() => {
    const [first] = withheld.value.values();
    if (!first) return [];
    const bySource = new Map<string, number>();
    for (const { source } of withheld.value.values()) {
      bySource.set(source, (bySource.get(source) ?? 0) + 1);
    }
    return [...bySource].map(([source, count]) => ({
      pageOrigin: first.pageOrigin,
      source,
      hidden: count,
      sent: count,
    }));
  });
  const highlightsVisible = shallowRef(true);
  const text = shallowRef<GuestScopeText[] | undefined>(options.text);
  const textDocuments = computed<ReadonlySet<string>>(
    () => new Set(text.value && document.value ? [document.value.uri] : []),
  );
  const consent = createSessionConsent(null);
  const kept = new Map<string, AnchorRequest>();
  const pageOrigin = (): string => {
    try {
      return new URL(document.value?.uri ?? '').origin;
    } catch {
      return 'null';
    }
  };
  const activateHandlers = new Set<(ids: string[]) => void>();

  const note = (line: string): void => {
    log.value = [...log.value.slice(-19), line];
  };

  return {
    document: shallowReadonly(document),
    documents,
    selection: shallowReadonly(selection),
    anchoring: shallowReadonly(anchoring),
    hovered: shallowReadonly(hovered),
    withheld: shallowReadonly(withheld),
    disclosures,
    highlightsVisible: shallowReadonly(highlightsVisible),
    textDocuments,
    log: shallowReadonly(log),

    setDocument(uri, title) {
      document.value = { uri, ...(title ? { title } : {}), links: [{ uri, relation: 'self' }] };
      selection.value = undefined;
      anchoring.value = new Map();
    },
    select(quote, context = {}) {
      const doc = document.value ?? documentFromLocation('');
      const source = doc.uri;
      selection.value = {
        document: doc,
        quote,
        target: {
          type: 'SpecificResource',
          source,
          selector: {
            type: 'TextQuoteSelector',
            exact: quote,
            ...(context.prefix ? { prefix: context.prefix } : {}),
            ...(context.suffix ? { suffix: context.suffix } : {}),
          },
        },
      };
    },
    setText(scopes) {
      text.value = scopes;
    },
    requestText(documentUri) {
      note('text request');
      return Promise.resolve(textDocuments.value.has(documentUri) ? text.value : undefined);
    },
    setAnchoringResult(id, state) {
      overrides.set(id, state);
    },
    hover(ids) {
      hovered.value = ids;
    },
    activate(ids) {
      for (const handler of activateHandlers) handler(ids);
    },

    anchor(requests: AnchorRequest[]) {
      const next = new Map(anchoring.value);
      const nextWithheld = new Map(withheld.value);
      const origin = pageOrigin();
      const pageKey = originKey(origin);
      for (const request of requests) {
        // Without a document there is no page to keep anything from.
        const source =
          request.public || !document.value
            ? undefined
            : foreignSources(request.target, pageKey).find(
                (s) => pageKey === null || !consent.has(pageKey, s),
              );
        if (source !== undefined) {
          kept.set(request.id, request);
          nextWithheld.set(request.id, { pageOrigin: origin, source });
          next.delete(request.id);
          continue;
        }
        kept.delete(request.id);
        nextWithheld.delete(request.id);
        next.set(request.id, overrides.get(request.id) ?? 'anchored');
      }
      anchoring.value = next;
      withheld.value = nextWithheld;
      note(`anchor ${requests.length}`);
    },
    unanchor(ids, documentUri) {
      if (documentUri !== undefined && documentUri !== document.value?.uri) return;
      const next = new Map(anchoring.value);
      const nextWithheld = new Map(withheld.value);
      for (const id of ids) {
        next.delete(id);
        nextWithheld.delete(id);
        kept.delete(id);
      }
      anchoring.value = next;
      withheld.value = nextWithheld;
      note(`unanchor ${ids.length}`);
    },
    focus(ids) {
      note(ids.length ? `focus ${ids.map(shortId).join(', ')}` : 'focus none');
    },
    showHighlights(visible) {
      highlightsVisible.value = visible;
      note(visible ? 'show highlights' : 'hide highlights');
    },
    scrollTo(id) {
      note(`scroll to ${shortId(id)}`);
    },
    clearSelection() {
      selection.value = undefined;
    },
    allow(origin, source) {
      const pageKey = originKey(origin);
      if (pageKey === null) return;
      consent.add(pageKey, source);
      note(`allow ${source} on ${origin}`);
      this.anchor([...kept.values()]);
    },
    onActivate(handler) {
      activateHandlers.add(handler);
      return () => activateHandlers.delete(handler);
    },
  };
}

function shortId(iri: string): string {
  return iri.slice(-8);
}
