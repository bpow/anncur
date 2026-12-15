import type { Annotation } from '@anncur/api-client';
import {
  caseFamilyProfile,
  caseIndividualProfile,
  caseVariantProfile,
  individualProfile,
  type JsonValue,
} from '@anncur/model';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { GUEST_KEY } from '../guest';
import { createFakeGuest, type FakeGuest } from '../guest/fake';
import { useAnnotationsStore } from '../stores/annotations';
import { useCurrentLinksStore } from '../stores/current-links';
import { useProfilesStore } from '../stores/profiles';
import { installFakeApi, json, problem } from '../test/fake-api';
import IndividualsPanel from './IndividualsPanel.vue';

const PAGE = 'https://example.org/article';
const iri = (n: number) => `https://x.example/annotations/0000000${n}`;

function annotation(n: number, profile: string, value: JsonValue): Annotation {
  return {
    '@context': 'http://www.w3.org/ns/anno.jsonld',
    id: iri(n),
    type: 'Annotation',
    target: { source: PAGE },
    body: { type: 'StructuredBody', profile, value },
  };
}

let guest: FakeGuest;

beforeEach(async () => {
  setActivePinia(createPinia());
  installFakeApi(({ url }) =>
    url.pathname === '/x/profiles'
      ? json(
          [caseIndividualProfile, individualProfile, caseVariantProfile, caseFamilyProfile].map(
            (p) => ({ ...p, builtin: true, enabled: true }),
          ),
        )
      : undefined,
  );
  await useProfilesStore().load();
  guest = createFakeGuest({ document: { uri: PAGE, links: [{ uri: PAGE, relation: 'self' }] } });
});

const mountPanel = () =>
  mount(IndividualsPanel, { global: { provide: { [GUEST_KEY as symbol]: guest } } });

describe('IndividualsPanel', () => {
  it('shows nothing while the page has no individuals or facts', () => {
    expect(mountPanel().find('details').exists()).toBe(false);
  });

  it('summarises each individual from its facts and finds the passages', async () => {
    const store = useAnnotationsStore();
    store.upsert(annotation(1, individualProfile.iri, { case: 'II-1' }));
    const link = { individuals: [iri(1)] };
    store.upsert(annotation(2, caseFamilyProfile.iri, { ...link, familyInfo: 'Father affected.' }));
    store.upsert(annotation(3, caseFamilyProfile.iri, { individuals: [iri(9)], familyInfo: 'x' }));
    const wrapper = mountPanel();
    expect(wrapper.find('summary').text()).toBe('Individuals (1)');
    const card = wrapper.find('article');
    expect(card.find('h2').text()).toContain('II-1');
    expect(card.text()).toContain('FamilyInfo');
    expect(card.text()).toContain('Father affected.');
    // No variant fact yet.
    expect(card.find('.incomplete').text()).toContain("must have required property 'variants'");
    expect(wrapper.find('.unlinked').text()).toContain('Fact 1');

    await card.find('button[aria-label^="Show where FamilyInfo"]').trigger('click');
    expect(guest.log.value.at(-1)).toBe(`scroll to ${iri(2).slice(-8)}`);

    store.upsert(annotation(4, caseVariantProfile.iri, { ...link, variant: 'c.1A>G' }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.incomplete').exists()).toBe(false);
    expect(wrapper.find('.variant').text()).toContain('c.1A>G');
  });

  it('marks individuals as current, until the page changes', async () => {
    const store = useAnnotationsStore();
    store.upsert(annotation(1, individualProfile.iri, { case: 'II-1' }));
    store.upsert(annotation(2, individualProfile.iri, { case: 'II-2' }));
    const wrapper = mountPanel();
    const current = useCurrentLinksStore();
    const boxes = wrapper.findAll('input[type="checkbox"]');
    await boxes[1]!.setValue(true);
    expect(current.of(individualProfile.iri)).toEqual([iri(2)]);
    expect(current.initialValue(caseFamilyProfile)).toEqual({ individuals: [iri(2)] });
    expect(current.initialValue(caseIndividualProfile)).toEqual({});

    guest.setDocument('https://example.org/other');
    await wrapper.vm.$nextTick();
    expect(current.of(individualProfile.iri)).toEqual([]);
  });

  it('does not call a fact unlinked, or a summary incomplete, when loading has failed', async () => {
    installFakeApi(({ url }) => {
      if (url.pathname !== '/x/search') return undefined;
      if (url.searchParams.has('after')) return problem(400, 'Bad Request');
      const items = [
        annotation(3, individualProfile.iri, { case: 'II-2' }),
        annotation(2, caseFamilyProfile.iri, { individuals: [iri(1)], familyInfo: 'x' }),
      ];
      return json({ total: 3, items, next: 'older' });
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    await expect(store.allLoaded(PAGE)).rejects.toThrow('Bad Request');
    const wrapper = mountPanel();
    expect(wrapper.text()).toContain('Not all annotations on this page could be loaded');
    expect(wrapper.text()).not.toContain('still loading');
    expect(wrapper.find('.incomplete').exists()).toBe(false);
    expect(wrapper.find('.unlinked').exists()).toBe(false);
  });

  it('does not call a fact unlinked while its individual may still be loading', async () => {
    let send = (): void => undefined;
    const second = new Promise<Response>((resolve) => {
      send = () =>
        resolve(
          json({ total: 2, items: [annotation(1, individualProfile.iri, { case: 'II-1' })] }),
        );
    });
    installFakeApi(({ url }) => {
      if (url.pathname !== '/x/search') return undefined;
      if (url.searchParams.has('after')) return second;
      const fact = annotation(2, caseVariantProfile.iri, { individual: iri(1), variant: 'c.1A>G' });
      return json({ total: 2, items: [fact], next: 'older' });
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    const wrapper = mountPanel();
    expect(wrapper.text()).toContain('still loading');
    expect(wrapper.text()).not.toContain('Facts without an individual');
    send();
    await store.allLoaded(PAGE);
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).not.toContain('still loading');
  });

  it('marks where the page names an individual by its label or an alias, and clears them', async () => {
    const text = 'Patient 1 (II-1) was seen. Patient 10 was not. Later, II-1 and patient 1 again.';
    guest.setText([{ text }]);
    const store = useAnnotationsStore();
    store.upsert(annotation(1, individualProfile.iri, { case: 'Patient 1', aliases: ['II-1'] }));
    store.upsert(
      annotation(2, caseFamilyProfile.iri, { individuals: [iri(1)], familyInfo: 'Cousins.' }),
    );
    const wrapper = mountPanel();
    const toggle = wrapper.find('button[aria-label="Show where the page names Patient 1"]');
    expect(toggle.attributes('aria-pressed')).toBe('false');

    await toggle.trigger('click');
    await flushPromises();
    expect(guest.log.value.slice(-2)).toEqual(['text request', 'anchor 4']);
    // "Patient 10" is not "Patient 1".
    expect(
      [...guest.anchoring.value.keys()].filter((id) => id.startsWith('mention:')),
    ).toHaveLength(4);
    expect(toggle.attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('[role="status"]').text()).toBe('4 places');

    await toggle.trigger('click');
    expect(guest.log.value.at(-1)).toBe('unanchor 4');
    expect(toggle.attributes('aria-pressed')).toBe('false');
  });
});
