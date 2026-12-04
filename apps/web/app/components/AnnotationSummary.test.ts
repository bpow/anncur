import { markdownLoaded } from '@anncur/ui/lazy-markdown';
import type { Annotation } from '@anncur/api-client';
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';
import { API_KEY } from '../api/client';
import { forgetLinkedAnnotations } from '../composables/link-labels';
import { fakeApi, json, problem } from '../test/fake-api';
import AnnotationSummary from './AnnotationSummary.vue';

// Renders its content, unlike the default stub.
const NuxtLink = defineComponent({
  props: { to: { type: String, required: true } },
  setup:
    (props, { slots }) =>
    () =>
      h('a', { href: props.to }, slots['default']?.()),
});

const PROFILE = 'https://anncur.example/profiles/test/1';
const INDIVIDUAL = 'https://anncur.example/profiles/individual/1';
const FACT = 'https://anncur.example/profiles/fact/1';
const SEEN = 'http://api.test/annotations/22222222-2222-4222-8222-222222222222';
// Another server's annotation, with the same identifier as SEEN.
const FOREIGN = 'http://other.test/annotations/22222222-2222-4222-8222-222222222222';
const HIDDEN = 'http://api.test/annotations/33333333-3333-4333-8333-333333333333';
const base: Annotation = {
  '@context': 'http://www.w3.org/ns/anno.jsonld',
  id: 'http://api.test/annotations/11111111-1111-4111-8111-111111111111',
  type: 'Annotation',
  target: 'https://journal.example/42',
};

function mountSummary(annotation: Annotation) {
  const api = fakeApi(({ url }) => {
    if (url.pathname === '/x/profiles') {
      return json([
        {
          iri: PROFILE,
          title: 'Test profile',
          schema: { type: 'object', properties: { kind: { title: 'Kind', type: 'string' } } },
        },
        {
          iri: FACT,
          title: 'Fact',
          schema: {
            type: 'object',
            properties: {
              individuals: {
                title: 'Individuals',
                type: 'array',
                items: { type: 'string' },
                annotation: { profile: INDIVIDUAL, label: 'case' },
              },
              proband: {
                title: 'Proband',
                type: 'string',
                annotation: { profile: INDIVIDUAL, label: 'name' },
              },
            },
          },
        },
      ]);
    }
    if (url.href === SEEN) {
      return json({
        ...base,
        id: SEEN,
        body: {
          type: 'StructuredBody',
          profile: INDIVIDUAL,
          value: { case: 'II-1', name: 'the proband' },
        },
      });
    }
    if (url.href === HIDDEN) return problem(404, 'Not Found');
    return undefined;
  });
  const wrapper = mount(AnnotationSummary, {
    props: { annotation },
    global: { provide: { [API_KEY as symbol]: api.client }, stubs: { NuxtLink } },
  });
  return { wrapper, api };
}

describe('AnnotationSummary', () => {
  it('renders the comment as Markdown, as the sidebar does', async () => {
    await markdownLoaded;
    const { wrapper, api } = mountSummary({
      ...base,
      body: {
        type: 'TextualBody',
        value: '**Proband** has <b>no</b> notes',
        purpose: 'commenting',
      },
    });
    const comment = wrapper.get('.markdown');
    expect(comment.find('strong').text()).toBe('Proband');
    expect(comment.find('b').exists()).toBe(false);
    await flushPromises();
    expect(api.calls).toHaveLength(0);
  });

  it('lays out a structured body with the labels its profile gives', async () => {
    const { wrapper } = mountSummary({
      ...base,
      body: { type: 'StructuredBody', profile: PROFILE, value: { kind: 'case' } },
    });
    expect(wrapper.get('dl').text()).toContain(PROFILE);
    await flushPromises();
    const terms = wrapper.findAll('dt').map((d) => d.text());
    expect(terms).toEqual(['Test profile', 'Kind']);
    expect(wrapper.get('dd').text()).toBe('case');
  });

  it('names the annotations a body links to, fetched when it is shown', async () => {
    const { wrapper, api } = mountSummary({
      ...base,
      body: { type: 'StructuredBody', profile: FACT, value: { individuals: [SEEN, HIDDEN] } },
    });
    await flushPromises();
    // Until its profile arrives the body isn't known to link anything.
    expect(api.calls.map((c) => c.url.pathname)).toEqual([
      '/x/profiles',
      '/annotations/22222222-2222-4222-8222-222222222222',
      '/annotations/33333333-3333-4333-8333-333333333333',
    ]);
    const individuals = () => wrapper.findAll('dd')[0]!;
    expect(individuals().text()).toBe("II-1, an annotation you can't see");
    const link = individuals().get('a');
    expect(link.attributes('href')).toBe('/browse/22222222-2222-4222-8222-222222222222');
    expect(link.text()).toBe('II-1');
  });

  const fetched = (api: { calls: { url: URL }[] }) =>
    api.calls.filter((c) => c.url.pathname.startsWith('/annotations/')).length;

  it("reads each field's own label from a linked annotation fetched once", async () => {
    const { wrapper, api } = mountSummary({
      ...base,
      body: {
        type: 'StructuredBody',
        profile: FACT,
        value: { individuals: [SEEN], proband: SEEN },
      },
    });
    await flushPromises();
    expect(wrapper.findAll('dd').map((d) => d.text())).toEqual(['II-1', 'the proband']);
    expect(fetched(api)).toBe(1);
  });

  it("doesn't take another server's annotation for this one's", async () => {
    const { wrapper } = mountSummary({
      ...base,
      body: { type: 'StructuredBody', profile: FACT, value: { individuals: [FOREIGN] } },
    });
    await flushPromises();
    expect(wrapper.get('dd').text()).toBe('a linked annotation');
    expect(wrapper.get('dd').find('a').exists()).toBe(false);
  });

  it('fetches linked annotations again when the session changes', async () => {
    const { wrapper, api } = mountSummary({
      ...base,
      body: { type: 'StructuredBody', profile: FACT, value: { individuals: [SEEN] } },
    });
    await flushPromises();
    expect(fetched(api)).toBe(1);
    forgetLinkedAnnotations();
    await flushPromises();
    expect(fetched(api)).toBe(2);
    expect(wrapper.get('dd').text()).toBe('II-1');
  });
});
