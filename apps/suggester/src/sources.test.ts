import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { articleFromBioc } from './bioc.ts';
import { articleFromHtml } from './html.ts';
import { documentKeys, savedSource } from './sources.ts';

const page = (body: string, head = '') =>
  `<!doctype html><html><head><title>A case</title>${head}</head><body><p>${body}</p></body></html>`;

async function saved(content: string, url: string) {
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'suggester-')), 'page.html');
  await writeFile(file, content);
  return savedSource({ html: [file], pdf: [], url })!();
}

describe('savedSource', () => {
  it('takes one file, a page or a PDF', () => {
    expect(savedSource({ html: [], pdf: [] })).toBeUndefined();
    expect(() => savedSource({ html: ['a.html'], pdf: ['a.pdf'] })).toThrow(/one --html or one/);
    expect(() => savedSource({ html: ['a.html', 'b.html'], pdf: [] })).toThrow(/not several/);
    expect(() => savedSource({ html: [], pdf: ['a.pdf', 'b.pdf'] })).toThrow(/not several/);
  });

  it('keys a file by its URL, not by the PMC id in it, and tells versions apart', async () => {
    const url = 'https://pmc.ncbi.nlm.nih.gov/articles/PMC123/';
    const first = await saved(page('One.'), url);
    expect(first.article.id).toBe('PMC123');
    expect(first.key).toBe(url);
    expect((await saved(page('One.'), url)).content).toBe(first.content);
    const second = await saved(page('Two.'), url);
    expect(second.key).toBe(url);
    expect(second.content).not.toBe(first.content);
    expect((await saved(page('One.'), `${url}bin/supp.html`)).key).not.toBe(first.key);
  });
});

describe('documentKeys', () => {
  const bioc = (doi: string) =>
    articleFromBioc({
      documents: [
        {
          passages: [
            { infons: { 'article-id_pmc': 'PMC1', 'article-id_doi': doi }, text: 'A case.' },
          ],
        },
      ],
    });
  const publisher = articleFromHtml(
    page('A case.', '<meta name="citation_doi" content="10.1000/Example.1">'),
    'https://journal.example/article/1',
  );

  it('meet for two copies of an article with the same DOI', () => {
    const keys = documentKeys(publisher);
    expect(documentKeys(bioc('10.1000/example.1')).some((k) => keys.includes(k))).toBe(true);
    expect(documentKeys(bioc('10.1000/example.2')).some((k) => keys.includes(k))).toBe(false);
  });
});
