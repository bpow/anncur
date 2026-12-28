import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinProfiles, canonicalizeUri } from '@anncur/model';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Article } from './bioc.ts';
import { documentKeys } from './sources.ts';

const CLI = fileURLToPath(new URL('cli.ts', import.meta.url));
const BIOC = fileURLToPath(new URL('../test/PMC0000001.json', import.meta.url));
/** The DOI of BIOC's article. */
const DOI = '10.1000/example.1';
const PDF = fileURLToPath(
  new URL('../../../packages/guest/corpus/cases/pdf-plos-ten-rules/original.pdf', import.meta.url),
);
const QUOTE = 'Patient 1, a 14-year-old boy, presented with syncope.';

let server: Server;
let base: string;
let dir: string;
let prompts: string[];
/** The endpoint fails on requests whose text contains this. */
let failOn: string | undefined;
let batches: Batch[];
/** The document each URI belongs to, as the server keeps them. */
let owners: Map<string, string>;

interface Batch {
  id: string;
  doc: string;
  key: string;
  keep?: string[];
  pending: boolean;
  engine: { name: string };
  document: Article['document'];
}

/** The server's choice: the document of the article's own URI, else one that a link leads to. */
function post(input: Batch): Batch | undefined {
  const uris = documentKeys(input as unknown as Article);
  const doc = uris.map((u) => owners.get(u)).find(Boolean) ?? `d${owners.size}`;
  const earlier = batches.filter((b) => b.doc === doc && b.key === input.key && b.pending);
  if (earlier.some((b) => input.keep?.includes(b.id))) return undefined;
  for (const b of earlier) b.pending = false;
  for (const uri of uris) if (!owners.has(uri)) owners.set(uri, doc);
  const batch = { ...input, id: `b${batches.length + 1}`, doc, pending: true };
  batches.push(batch);
  return batch;
}

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      const send = (json: unknown) => response.end(JSON.stringify(json));
      if (request.url === '/x/profiles') {
        send(builtinProfiles.map((p) => ({ ...p, builtin: true, enabled: true })));
      } else if (request.url === '/x/suggestion-batches') {
        const batch = post(JSON.parse(body) as Batch);
        response.statusCode = batch ? 201 : 409;
        send(batch ?? { title: 'Conflict', status: 409 });
      } else if (request.url?.startsWith('/x/suggestion-batches?')) {
        const uri = new URL(request.url, base).searchParams.get('uri')!;
        if (/[^\w\-.~:/?#@!$&'()*+,;=%]/.test(uri)) {
          response.statusCode = 400;
          return send({ title: 'Bad Request', status: 400 });
        }
        const doc = owners.get(canonicalizeUri(uri)!);
        const items = batches.filter((b) => b.pending && b.doc === doc);
        send({ total: items.length, items });
      } else if (request.url?.endsWith('/chat/completions')) {
        prompts.push(body);
        if (failOn && body.includes(failOn)) {
          response.statusCode = 500;
          return send({ error: { message: 'out of memory' } });
        }
        const suggestions = body.includes(QUOTE)
          ? [{ quote: QUOTE, value: { case: 'Patient 1' } }]
          : [];
        send({
          choices: [
            { message: { content: JSON.stringify({ suggestions }) }, finish_reason: 'stop' },
          ],
        });
      } else send([]);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(async () => {
  prompts = [];
  failOn = undefined;
  batches = [];
  owners = new Map();
  dir = await mkdtemp(path.join(tmpdir(), 'suggester-'));
});

function run(...args: string[]): Promise<{ code: number; stderr: string }> {
  const fixed = ['--api', base, '--endpoint', base, '--model', 'm', '--group', 'g'];
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, 'run', ...fixed, '--profile', 'individual', ...args],
      { env: { ...process.env, ANNCUR_TOKEN: 'cat_x' } },
      (error, _stdout, stderr) =>
        resolve({ code: error ? Number(error.code ?? -1) : 0, stderr: stderr.toString() }),
    );
  });
}

async function save(body: string, head = ''): Promise<string> {
  const file = path.join(dir, 'page.html');
  await writeFile(file, `<!doctype html><html><head>${head}</head><body>${body}</body></html>`);
  return file;
}

describe('run', { timeout: 30_000 }, () => {
  it('posts a saved page, telling the model to pass over what is not the article', async () => {
    const html = await save(`<p>${QUOTE}</p>`);
    const { code } = await run('--html', html, '--url', 'https://journal.example/1');
    expect(code).toBe(0);
    expect(batches.map((b) => b.document.uri)).toEqual(['https://journal.example/1']);
    expect(prompts[0]).toContain('reference list');
    await run('--bioc', BIOC);
    expect(prompts.at(-1)).not.toContain('reference list');
  });

  it('refuses a page and a PDF together', async () => {
    const { code, stderr } = await run('--html', await save(QUOTE), '--pdf', PDF);
    expect(code).toBe(2);
    expect(stderr).toMatch(/one --html or one --pdf/);
    expect(prompts).toEqual([]);
  });

  it('goes on past a page with preload links it cannot follow', async () => {
    const html = await save(
      `<p>${QUOTE}</p>`,
      `<link rel="preload" as="fetch" href="/data.json"><link rel="preload" as="fetch" href="http://[">`,
    );
    const args = ['--html', html, '--url', 'https://journal.example/1', '--bioc', BIOC];
    const { code, stderr } = await run(...args);
    expect(stderr).not.toContain('Invalid URL');
    expect(code).toBe(0);
    expect(batches).toHaveLength(2);
  });

  it('fails an article with no text, and does not record it', async () => {
    const state = path.join(dir, 'state.json');
    const html = await save('<div id="root"></div>');
    const args = ['--html', html, '--url', 'https://journal.example/1', '--state', state];
    const { code, stderr } = await run(...args);
    expect(code).toBe(1);
    expect(stderr).toMatch(/no text to read/);
    await expect(readFile(state)).rejects.toThrow('ENOENT');

    await save(`<p>${QUOTE}</p>`);
    expect((await run(...args)).code).toBe(0);
    expect(batches).toHaveLength(1);
    expect((await run(...args)).stderr).toMatch(/done already/);
    expect(batches).toHaveLength(1);
  });

  it("reads a supplement under its article's PMC id as well as the article", async () => {
    const url = 'https://pmc.ncbi.nlm.nih.gov/articles/instance/PMC0000001/bin/supp1.html';
    const html = await save(`<p>${QUOTE}</p>`);
    const { stderr } = await run('--html', html, '--url', url, '--bioc', BIOC);
    expect(stderr).not.toMatch(/done already|skipped/);
    expect(batches).toHaveLength(2);
  });

  it('keeps the first batch when another copy leads to the same document', async () => {
    const url = 'https://pmc.ncbi.nlm.nih.gov/articles/PMC0000001/';
    const html = await save(`<p>${QUOTE}</p>`);
    const { code, stderr } = await run('--html', html, '--url', url, '--bioc', BIOC);
    expect(code).toBe(0);
    expect(stderr).toMatch(/PMC0000001: skipped, .*: batch b1 from/);
    expect(batches).toHaveLength(1);
  });

  it('keeps the batch another copy got in an earlier run, unless forced', async () => {
    const state = ['--state', path.join(dir, 'state.json')];
    const url = 'https://pmc.ncbi.nlm.nih.gov/articles/PMC0000001/';
    const page = ['--html', await save(`<p>${QUOTE}</p>`), '--url', url];
    await run(...page, ...state);
    expect((await run('--bioc', BIOC, ...state)).stderr).toMatch(
      /batch b1 from .*--force replaces them/,
    );
    expect(batches).toHaveLength(1);

    await run('--bioc', BIOC, ...state, '--force');
    expect(batches).toHaveLength(2);
    await save(`<p>${QUOTE} More.</p>`);
    expect((await run(...page, ...state)).stderr).toMatch(/batch b2 from PMC0000001/);
    expect(batches).toHaveLength(2);
  });

  it('keeps the batch of a copy read in part, and reads that copy again', async () => {
    const state = ['--state', path.join(dir, 'state.json')];
    const url = 'https://pmc.ncbi.nlm.nih.gov/articles/PMC0000001/';
    const html = await save(
      `<p>${QUOTE}</p><p>${'Methods were as before. '.repeat(20)}Closing remarks.</p>`,
    );
    const page = ['--html', html, '--url', url, '--chunk-chars', '300', ...state];
    failOn = 'Closing remarks';
    const partial = await run(...page);
    expect(partial).toMatchObject({ code: 1, stderr: expect.stringMatching(/failed/) as string });
    expect(batches).toHaveLength(1);

    failOn = undefined;
    expect((await run('--bioc', BIOC, ...state)).stderr).toMatch(
      /batch b1 from https:.*--force replaces them/,
    );
    expect(batches).toHaveLength(1);

    expect((await run(...page)).code).toBe(0);
    expect(batches.map((b) => b.pending)).toEqual([false, true]);
    expect((await run(...page)).stderr).toMatch(/done already/);
  });

  it('runs an earlier version of a saved page again after a later one', async () => {
    const html = await save(`<p>${QUOTE}</p>`);
    const url = 'https://journal.example/1';
    const args = ['--html', html, '--url', url, '--state', path.join(dir, 'state.json')];
    await run(...args);
    await save(`<p>${QUOTE} More.</p>`);
    await run(...args);
    await save(`<p>${QUOTE}</p>`);
    await run(...args);
    expect(batches).toHaveLength(3);
  });

  it('is refused by the server for a copy that only shares a DOI, and remembers it', async () => {
    const state = ['--state', path.join(dir, 'state.json')];
    const html = await save(`<p>${QUOTE}</p>`, `<meta name="citation_doi" content="${DOI}">`);
    await run('--html', html, '--url', 'https://journal.example/1', ...state);
    const asked = prompts.length;
    const refused = await run('--bioc', BIOC, ...state);
    expect(refused).toMatchObject({ code: 0, stderr: expect.stringMatching(/skipped/) as string });
    expect(prompts.length).toBeGreaterThan(asked);
    const askedTwice = prompts.length;
    expect((await run('--bioc', BIOC, ...state)).stderr).toMatch(/skipped/);
    expect(prompts).toHaveLength(askedTwice);

    batches[0]!.pending = false;
    await run('--bioc', BIOC, ...state);
    expect(batches).toHaveLength(2);
  });

  it('runs again after its batch replaced one that has decided items', async () => {
    const state = ['--state', path.join(dir, 'state.json')];
    const url = 'https://pmc.ncbi.nlm.nih.gov/articles/PMC0000001/';
    await run('--html', await save(`<p>${QUOTE}</p>`), '--url', url, ...state);
    await run('--bioc', BIOC, ...state, '--force');
    await run('--bioc', BIOC, ...state, '--instructions', 'Only cases in MYH7');
    expect(batches).toHaveLength(3);
  });

  it('looks up a DOI that is no valid URI', async () => {
    const file = path.join(dir, 'sici.json');
    const doi = '10.1002/(SICI)1097[1]<1::AID>3.0';
    await writeFile(file, (await readFile(BIOC, 'utf8')).replaceAll(DOI, doi));
    const html = await save(
      `<p>${QUOTE}</p>`,
      `<meta name="citation_doi" content="${doi.replace('<', '&lt;')}">`,
    );
    const { code } = await run('--html', html, '--url', 'https://j.example/1', '--bioc', file);
    expect(code).toBe(0);
    expect(batches).toHaveLength(1);
  });

  it('posts a supplement on a document of its own beside its article', async () => {
    const supplement = 'https://journal.example/supp.html';
    owners.set(supplement, 'supplement');
    const state = ['--state', path.join(dir, 'state.json')];
    await run('--bioc', BIOC, ...state);
    const html = await save(`<p>${QUOTE}</p>`, `<meta name="citation_doi" content="${DOI}">`);
    await run('--html', html, '--url', supplement, ...state);
    expect(batches.map((b) => b.doc)).toEqual([expect.any(String), 'supplement']);
  });

  it('posts an article whose DOI a supplement on a document of its own also names', async () => {
    const supplement = 'https://journal.example/supp.html';
    owners.set(supplement, 'supplement');
    owners.set('https://pmc.ncbi.nlm.nih.gov/articles/PMC0000001/', 'article');
    owners.set(`doi:${DOI}`, 'article');
    const html = await save(`<p>${QUOTE}</p>`, `<meta name="citation_doi" content="${DOI}">`);
    await run('--html', html, '--url', supplement, '--bioc', BIOC);
    expect(batches.map((b) => b.doc)).toEqual(['supplement', 'article']);
  });

  it('goes on past an article with a DOI it cannot read', async () => {
    const bad = path.join(dir, 'bad.json');
    const text = await readFile(BIOC, 'utf8');
    await writeFile(bad, text.replaceAll(DOI, '10.1000/50%off').replaceAll('0000001', '0000002'));
    const { code } = await run('--bioc', bad, '--bioc', BIOC);
    expect(code).toBe(0);
    expect(batches).toHaveLength(2);
  });
});
