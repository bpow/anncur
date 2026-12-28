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
