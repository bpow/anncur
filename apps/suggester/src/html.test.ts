import { describe, expect, it } from 'vitest';
import { articleFromHtml, decodeHtml } from './html.ts';

const page = (head: string) =>
  `<!doctype html><html><head><title>A case</title>${head}</head><body><p>Patient 1 presented with syncope.</p></body></html>`;

describe('articleFromHtml', () => {
  it('names a publisher page by its DOI', () => {
    const article = articleFromHtml(
      page('<meta name="citation_doi" content="10.1000/Example.1">'),
      'https://journal.example/article/123',
    );
    expect(article.id).toBe('10.1000/example.1');
    expect(article.document.uri).toBe('https://journal.example/article/123');
  });

  it('names a PMC page by its PMC id, and a page with neither by its URL', () => {
    expect(articleFromHtml(page(''), 'https://pmc.ncbi.nlm.nih.gov/articles/pmc123/').id).toBe(
      'PMC123',
    );
    expect(articleFromHtml(page(''), 'https://journal.example/article/123').id).toBe(
      'https://journal.example/article/123',
    );
  });
});

describe('decodeHtml', () => {
  const latin = (html: string) => Uint8Array.from(html, (c) => c.charCodeAt(0));

  it('reads the encoding the page declares, else UTF-8', () => {
    const declared = (meta: string) => decodeHtml(latin(`${meta}<p>proband\x92s M\xfcller`));
    expect(declared('<meta charset="windows-1252">')).toContain('proband’s Müller');
    expect(
      declared('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">'),
    ).toContain('proband’s Müller');
    expect(declared('<meta charset=windows-1252/>')).toContain('proband’s Müller');
    expect(decodeHtml(new TextEncoder().encode('<p>Müller'))).toBe('<p>Müller');
  });

  it.each([
    '<!-- <meta charset="windows-1252"> -->',
    '<meta name="description" content="Pages with charset=windows-1252 > others">',
    '<meta name="x" data-charset="windows-1252">',
    `<html data-template='<meta charset=windows-1252>'>`,
    `<html data-start="<!--"><body title=don't>`,
  ])('passes over what only looks like a declaration: %s', (before) => {
    const text = `${before}<META CHARSET=utf-8><p>Müller`;
    expect(decodeHtml(new TextEncoder().encode(text))).toBe(text);
  });

  it('puts a byte order mark before what the page declares', () => {
    const text = '<meta charset="windows-1252"><p>Müller';
    expect(decodeHtml(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)]))).toBe(
      text,
    );
    expect(decodeHtml(new Uint8Array(Buffer.from(`\ufeff${text}`, 'utf16le')))).toBe(text);
  });

  it('refuses a page it would corrupt', () => {
    expect(() => decodeHtml(latin('<p>M\xfcller'))).toThrow(/declares no encoding/);
    expect(() => decodeHtml(latin('<meta charset="utf-8"><p>M\xfcller'))).toThrow(/utf-8/);
    expect(() => decodeHtml(latin('<meta charset="nonsense"><p>x'))).toThrow(/nonsense/);
  });
});
