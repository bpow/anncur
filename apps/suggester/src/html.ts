/**
 * An article from a saved web page: a publisher's article page, or a PMC
 * page for an article PMC will not serve as text (publishers who do not
 * allow it, author manuscripts). The text is the page's as the guest
 * reads it (the body, by the model's text rules), so quotes found here are
 * found on the page the curator opens; the identifiers are those the guest
 * would report (ADR 0014).
 */
import { collectDocument } from '@anncur/guest/document-metadata';
import { blockStarts, createDomAdapter, extractText, type DomLikeNode } from '@anncur/model';
import { Window } from 'happy-dom';
import { articleIdOf, type Article, type Passage } from './bioc.ts';

/** Comments and tags, read whole so that a `<meta` inside one, or in an attribute, is passed over. */
const MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<\/?([a-z][^\s/>]*)((?:=\s*(?:"[^"]*"|'[^']*')|=(?!\s*["'])|[^=>])*)>/gi;
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

/** The encoding a page's first `meta` to name one gives, by `charset` or as its `Content-Type`. */
function declaredEncoding(head: string): string | undefined {
  for (const [, element, tag = ''] of head.matchAll(MARKUP)) {
    if (element?.toLowerCase() !== 'meta') continue;
    const attributes = new Map<string, string>();
    for (const [, name = '', double, single, bare] of tag.matchAll(ATTRIBUTE)) {
      const key = name.toLowerCase();
      if (!attributes.has(key)) attributes.set(key, (double ?? single ?? bare ?? '').trim());
    }
    const charset =
      attributes.get('charset') ||
      (attributes.get('http-equiv')?.toLowerCase() === 'content-type' &&
        /\bcharset\s*=\s*["']?\s*([^\s"';]+)/i.exec(attributes.get('content') ?? '')?.[1]);
    // `<meta charset=utf-8/>` has the slash in its value.
    if (charset) return charset.replace(/\/$/, '');
  }
  return undefined;
}

/** A saved page's text, in the encoding its byte order mark or its `meta` names, else UTF-8. */
export function decodeHtml(data: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(data.subarray(0, 4096));
  const declared = declaredEncoding(head);
  let encoding = declared ?? 'utf-8';
  if (head.startsWith('\u00ff\u00fe')) encoding = 'utf-16le';
  else if (head.startsWith('\u00fe\u00ff')) encoding = 'utf-16be';
  // A `meta` that could be read as ASCII is not in UTF-16, whatever it says (HTML, 13.2.3.2).
  else if (head.startsWith('\u00ef\u00bb\u00bf') || /^utf-?16/i.test(encoding)) encoding = 'utf-8';
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(data);
  } catch {
    throw new Error(
      declared
        ? `the page is not readable in the encoding it declares, ${declared}; save it again as UTF-8`
        : 'the page is not in UTF-8 and declares no encoding; save it again as UTF-8',
    );
  }
}

function openWindow(url?: string): Window {
  const window = new Window(url ? { url } : {});
  // happy-dom fetches `<link rel="preload" as="fetch">` with no setting against it, and an
  // address it cannot parse is an unhandled rejection, which ends the process.
  Object.defineProperty(window.HTMLLinkElement.prototype, 'as', { get: () => '' });
  return window;
}

export function articleFromHtml(html: string, url?: string): Article {
  const probe = openWindow();
  probe.document.write(html);
  const canonical =
    probe.document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? undefined;
  probe.close();
  const href = url ?? canonical;
  if (!href) throw new Error('give the page its URL with --url: it names no canonical link');
  const window = openWindow(href);
  const document = window.document;
  document.write(html);
  const root = document.body as unknown as DomLikeNode;
  const map = extractText(root, createDomAdapter());
  const starts = blockStarts(root, map);
  const chars = [...map.text];
  const bounds = [0, ...starts, chars.length];
  const passages: Passage[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const text = chars
      .slice(bounds[i], bounds[i + 1])
      .join('')
      .trim();
    if (text) passages.push({ n: passages.length + 1, section: '', text });
  }
  const found = collectDocument(document);
  window.close();
  const metadata = {
    uri: found.uri,
    ...(found.title ? { title: found.title } : {}),
    links: found.links.map(({ uri, relation }) => ({ uri, relation })),
  };
  return {
    id: articleIdOf(metadata),
    ...(found.title ? { title: found.title } : {}),
    scopes: [{ key: 'body', text: map.text, blockStarts: starts }],
    passages,
    document: metadata,
  };
}
