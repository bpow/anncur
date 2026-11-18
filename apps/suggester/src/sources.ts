/**
 * Where a run's articles come from, and what it has to know about each
 * besides its text: how the state file names it, and which documents it
 * would post to.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { canonicalizeDoi, canonicalizeUri, dcIdentifierUri, resolveLink } from '@anncur/model';
import type { Article } from './bioc.ts';
import { articleFromHtml, decodeHtml } from './html.ts';
import { articleFromPdf } from './pdf.ts';

export interface Source {
  article: Article;
  /** What the state file records the article under. */
  key: string;
  /** A saved file's digest: another version of it is another run. */
  content?: string;
  /** What the model is told about this kind of source, besides the curator's own guidance. */
  guidance?: string;
}

/**
 * Quotes must be found in the whole page as the guest reads it, so the
 * references and navigation stay in the text and the model is told to pass
 * over them. BioC marks its references, and they are left out there.
 */
export const WHOLE_FILE_GUIDANCE =
  "The document is a whole page or file, not only the article's text. Ignore the site's navigation, links to other articles and the reference list. Suggest only what this article itself reports, never something known only from the title of a cited work.";

export interface SavedOptions {
  html: readonly string[];
  pdf: readonly string[];
  url?: string | undefined;
}

export function savedSource(options: SavedOptions): (() => Promise<Source>) | undefined {
  const { html, pdf, url } = options;
  if (html.length + pdf.length > 1) {
    throw new Error('give one --html or one --pdf, not several: --url can describe only one file');
  }
  const file = pdf[0] ?? html[0];
  if (file === undefined) return undefined;
  return async () => {
    const data = await readFile(file);
    // Before PDF.js reads the data: it takes the buffer over.
    const content = createHash('sha256').update(data).digest('hex');
    const article = pdf.length
      ? await articleFromPdf(new Uint8Array(data), url)
      : articleFromHtml(decodeHtml(data), url);
    // Not the article's id: a supplement has its article's PMC id in its URL.
    return { article, key: article.document.uri, content, guidance: WHOLE_FILE_GUIDANCE };
  };
}

/**
 * The normalized URIs by which the server would find the article's
 * document (`normalizeLinks` in apps/api/src/documents/service.ts), its
 * own address first.
 */
export function documentKeys({ document }: Article): string[] {
  const keys = document.links.map(({ uri, relation }) => {
    switch (relation) {
      case 'self':
      case 'pdf_fingerprint':
        return canonicalizeUri(uri);
      case 'doi':
        return canonicalizeDoi(uri);
      case 'dc_identifier':
        return dcIdentifierUri(uri);
      case 'canonical':
      case 'og_url':
      case 'shortlink':
      case 'pdf_url':
        return resolveLink(uri, document.uri);
      default:
        return null;
    }
  });
  return [...new Set([canonicalizeUri(document.uri), ...keys])].filter((k) => k !== null);
}
