import {
  canonicalizeDoi,
  canonicalizeUri,
  dcIdentifierUri,
  pdfFingerprintUri,
} from './canonicalize.js';
import { isProxiedFormOf, isUnderProxy } from './proxy.js';

/** How a URI came to identify a document. Stored in `document_uris.relation`. */
export const DOCUMENT_URI_RELATIONS = [
  'self',
  'canonical',
  'shortlink',
  'alternate',
  'og_url',
  'dc_identifier',
  'doi',
  'pdf_fingerprint',
  'pdf_url',
  'unproxied',
] as const;

export type DocumentUriRelation = (typeof DOCUMENT_URI_RELATIONS)[number];

/** What a client reports about the page it is annotating. */
export interface PageMetadata {
  /** The page's own URL (`location.href`), or the PDF's URL. */
  url: string;
  title?: string;
  /** `<link rel="canonical">` */
  canonical?: string;
  /** `<link rel="shortlink">` */
  shortlink?: string;
  /** `<meta property="og:url">` */
  ogUrl?: string;
  /** `<meta name="dc.identifier">`, every occurrence */
  dcIdentifiers?: string[];
  /** `<meta name="dc.relation.ispartof">` */
  dcRelationIsPartOf?: string;
  /** `<meta name="citation_doi">` (Highwire), or any DOI the client found */
  doi?: string;
  /** `<meta name="citation_pdf_url">` */
  pdfUrl?: string;
  /** PDF.js fingerprint of a PDF document */
  pdfFingerprint?: string;
}

export interface DocumentUri {
  /** The URI as reported. */
  uri: string;
  /** The canonical lookup form. */
  normalized: string;
  relation: DocumentUriRelation;
}

/** Relations in order of trust; the first wins when two produce the same normalized URI. */
const PRECEDENCE: DocumentUriRelation[] = [
  'self',
  'pdf_fingerprint',
  'canonical',
  'unproxied',
  'doi',
  'dc_identifier',
  'og_url',
  'shortlink',
  'pdf_url',
];

/**
 * The set of URIs that identify the document a page describes, with the
 * guards from docs/document-identity.md applied: links resolve against the
 * page URL, must be http(s), and a link to a site's root is ignored because
 * it almost always comes from a misconfigured template.
 */
export function deriveDocumentUris(page: PageMetadata): DocumentUri[] {
  const candidates: DocumentUri[] = [];
  const add = (
    uri: string | undefined,
    relation: DocumentUriRelation,
    normalized: string | null,
  ): void => {
    if (!uri || !normalized) return;
    candidates.push({ uri, normalized, relation });
  };

  const self = canonicalizeUri(page.url);
  add(page.url, 'self', self);
  if (page.pdfFingerprint) {
    const uri = pdfFingerprintUri(page.pdfFingerprint);
    add(uri, 'pdf_fingerprint', uri);
  }
  add(page.canonical, 'canonical', resolveLink(page.canonical, page.url));
  add(page.doi, 'doi', page.doi ? canonicalizeDoi(page.doi) : null);
  for (const id of page.dcIdentifiers ?? []) {
    add(id, 'dc_identifier', dcIdentifierUri(id, page.dcRelationIsPartOf));
  }
  add(page.ogUrl, 'og_url', resolveLink(page.ogUrl, page.url));
  add(page.shortlink, 'shortlink', resolveLink(page.shortlink, page.url));
  add(page.pdfUrl, 'pdf_url', resolveLink(page.pdfUrl, page.url));

  return rankDocumentUris(candidates);
}

/** Orders URIs by trust and keeps the most trusted of those sharing a normalized form. */
export function rankDocumentUris(candidates: DocumentUri[]): DocumentUri[] {
  const ranked = [...candidates].sort(
    (a, b) => PRECEDENCE.indexOf(a.relation) - PRECEDENCE.indexOf(b.relation),
  );
  const seen = new Set<string>();
  return ranked.filter((c) => {
    if (seen.has(c.normalized)) return false;
    seen.add(c.normalized);
    return true;
  });
}

/** Resolve a link against the page URL and canonicalize it, applying the root guard. */
export function resolveLink(link: string | undefined, base: string): string | null {
  if (!link || link.trim() === '') return null;
  let absolute: string;
  try {
    absolute = new URL(link.trim(), base).href;
  } catch {
    return null;
  }
  const normalized = canonicalizeUri(absolute);
  if (!normalized || !normalized.startsWith('https://')) return null;
  if (isSiteRoot(normalized)) return null;
  return normalized;
}

function isSiteRoot(normalized: string): boolean {
  const url = new URL(normalized);
  return url.pathname === '/' && url.search === '';
}

/** Hosts, and paths on them, where articles are open to read without a subscription. */
const OPEN_REPOSITORIES: readonly { host: string; path?: string }[] = [
  { host: 'pmc.ncbi.nlm.nih.gov' },
  { host: 'www.ncbi.nlm.nih.gov', path: '/pmc/' },
  { host: 'europepmc.org' },
  { host: 'www.biorxiv.org' },
  { host: 'www.medrxiv.org' },
  { host: 'arxiv.org' },
];

/** Among a publisher's own addresses, which relation to show first. */
const SHOWN_FIRST: DocumentUriRelation[] = ['canonical', 'unproxied', 'self'];

/**
 * The address to show for a document (ADR 0049): an open repository's, else
 * the publisher's, else the DOI's, and a proxied one only when there is
 * nothing else, since it opens for one institution's members only. Among
 * equals the first given wins, so pass links oldest first. `proxies` are the
 * listed proxy hosts, for a proxied address whose publisher's address the
 * document does not hold.
 *
 * Links are stored as pages reported them, so some are relative, bare DOIs
 * or PDF fingerprints, which must not be used as an `href`: those are
 * skipped, apart from DOIs, which are shown through doi.org.
 */
export function preferredAddress(
  links: readonly { uri: string; relation: DocumentUriRelation }[],
  proxies: readonly string[] = [],
): string | undefined {
  // A host that encodes another of the document's hosts is that host behind a proxy.
  const hosts = [...new Set(links.map((l) => hostOf(l.uri)))].filter((h) => h !== undefined);
  let best: { address: string; rank: number } | undefined;
  for (const link of links) {
    const candidate = rankLink(link, hosts, proxies);
    if (candidate && (!best || candidate.rank < best.rank)) best = candidate;
  }
  return best?.address;
}

function rankLink(
  link: { uri: string; relation: DocumentUriRelation },
  hosts: readonly string[],
  proxies: readonly string[],
): { address: string; rank: number } | undefined {
  if (link.relation === 'doi') {
    const doi = canonicalizeDoi(link.uri);
    if (!doi) return undefined;
    // Segment by segment: a `?` or `#` in the name is part of it, not of the URL.
    const name = doi.slice(4).split('/').map(encodeURIComponent).join('/');
    return { address: `https://doi.org/${name}`, rank: 20 };
  }
  let url: URL;
  try {
    url = new URL(link.uri);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  if (isUnderProxy(url.hostname, proxies) || hosts.some((h) => isProxiedFormOf(url.hostname, h))) {
    return { address: link.uri, rank: 30 };
  }
  const open = OPEN_REPOSITORIES.some(
    (r) => r.host === url.hostname && url.pathname.startsWith(r.path ?? '/'),
  );
  if (open) return { address: link.uri, rank: 0 };
  const shown = SHOWN_FIRST.indexOf(link.relation);
  return { address: link.uri, rank: 10 + (shown < 0 ? SHOWN_FIRST.length : shown) };
}

function hostOf(uri: string): string | undefined {
  try {
    return new URL(uri).hostname;
  } catch {
    return undefined;
  }
}
