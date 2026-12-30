import {
  caseFamilyProfile,
  caseIndividualProfile,
  evidenceExcerptProfile,
  individualProfile,
  type BodyProfile,
  type JsonValue,
} from '@anncur/model';
import type { Annotation } from '@anncur/api-client';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import { useAnnotationsStore } from '../stores/annotations';
import { useProfilesStore } from '../stores/profiles';
import { installFakeApi, json, problem } from '../test/fake-api';
import StructuredBodyEditor from './StructuredBodyEditor.vue';
import StructuredBodyView from './StructuredBodyView.vue';

describe('StructuredBodyEditor', () => {
  it('builds fields from the profile schema', () => {
    const wrapper = mount(StructuredBodyEditor, {
      props: { profile: evidenceExcerptProfile, modelValue: {} },
    });
    const kind = wrapper.find('input[name="kind"]');
    expect(kind.exists()).toBe(true);
    expect(kind.attributes('required')).toBeDefined();
    const confidence = wrapper.find('select[name="confidence"]');
    expect(confidence.findAll('option').map((o) => o.text())).toEqual([
      '—',
      'low',
      'medium',
      'high',
    ]);
    expect(wrapper.find('textarea[name="summary"]').exists()).toBe(true);
    expect(wrapper.find('input[name="identifiers"]').exists()).toBe(true);
  });

  it('marks a required list field required until it has an item', async () => {
    const profile: BodyProfile = {
      ...evidenceExcerptProfile,
      schema: { ...evidenceExcerptProfile.schema, required: ['kind', 'identifiers'] },
    };
    const wrapper = mount(StructuredBodyEditor, { props: { profile, modelValue: {} } });
    const identifiers = () => wrapper.find('input[name="identifiers"]');
    expect(identifiers().attributes('required')).toBeDefined();
    expect(identifiers().attributes('aria-required')).toBe('true');
    await wrapper.setProps({ modelValue: { identifiers: ['PMID:1'] } });
    expect(identifiers().attributes('required')).toBeUndefined();
    expect(identifiers().attributes('aria-required')).toBe('true');
  });

  it('emits the value with text, list and textarea fields set and empty ones dropped', async () => {
    const wrapper = mount(StructuredBodyEditor, {
      props: { profile: evidenceExcerptProfile, modelValue: { summary: 'old' } },
    });
    await wrapper.find('input[name="kind"]').setValue('case');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      { summary: 'old', kind: 'case' },
    ]);

    await wrapper.setProps({ modelValue: { summary: 'old', kind: 'case' } });
    const identifiers = wrapper.find('input[name="identifiers"]');
    expect(wrapper.find(`label[for="${identifiers.attributes('id')}"]`).text()).toBe('identifiers');
    await identifiers.setValue('PMID:1');
    await identifiers.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    await wrapper.setProps({
      modelValue: { summary: 'old', kind: 'case', identifiers: ['PMID:1'] },
    });
    await identifiers.setValue('HGNC:2');
    await identifiers.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
      { summary: 'old', kind: 'case', identifiers: ['PMID:1', 'HGNC:2'] },
    ]);

    await wrapper.setProps({ modelValue: { summary: 'old', kind: 'case' } });
    await wrapper.find('textarea[name="summary"]').setValue('');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([{ kind: 'case' }]);
  });

  it('shows validation errors under the field they point at', () => {
    const wrapper = mount(StructuredBodyEditor, {
      props: {
        profile: evidenceExcerptProfile,
        modelValue: { kind: 'case', identifiers: ['bad'] },
        errors: [
          { instancePath: '/value/identifiers/0', message: 'must match pattern' },
          { instancePath: '/value', message: 'must have required property kind' },
        ],
      },
    });
    const errors = wrapper.findAll('[role="alert"]').map((e) => e.text());
    expect(errors).toEqual(['must match pattern', 'must have required property kind']);
    const identifiers = wrapper.findAll('div').find((f) => f.find('[name="identifiers"]').exists());
    expect(identifiers?.text()).toContain('must match pattern');
  });

  describe('object lists', () => {
    const profile: BodyProfile = {
      iri: 'https://anncur.example/profiles/test-list/1',
      title: 'List test',
      schema: {
        type: 'object',
        required: ['variants'],
        properties: {
          variants: {
            title: 'Variants',
            type: 'array',
            minItems: 1,
            items: {
              title: 'Variant',
              type: 'object',
              required: ['variant'],
              properties: { gene: { type: 'string' }, variant: { type: 'string' } },
            },
          },
        },
      },
    };

    it('adds, edits and removes items', async () => {
      const wrapper = mount(StructuredBodyEditor, { props: { profile, modelValue: {} } });
      await wrapper.find('button:not(.link)').trigger('click');
      expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([{ variants: [{}] }]);

      await wrapper.setProps({ modelValue: { variants: [{ gene: 'MYH7' }, {}] } });
      expect(wrapper.find<HTMLTextAreaElement>('[name="variants.0.gene"]').element.value).toBe(
        'MYH7',
      );
      await wrapper.find('[name="variants.1.variant"]').setValue('c.1208G>A');
      expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([
        { variants: [{ gene: 'MYH7' }, { variant: 'c.1208G>A' }] },
      ]);

      await wrapper.find('button.link').trigger('click');
      expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([{ variants: [{}] }]);

      await wrapper.setProps({ modelValue: { variants: [{}] } });
      await wrapper.find('button.link').trigger('click');
      expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([{}]);
    });

    it('shows item errors inside the item and list errors under the list', () => {
      const wrapper = mount(StructuredBodyEditor, {
        props: {
          profile,
          modelValue: { variants: [{ gene: 'MYH7' }] },
          errors: [
            { instancePath: '/value/variants/0', message: 'must have required property variant' },
            { instancePath: '/value/variants', message: 'must NOT have fewer than 1 items' },
          ],
        },
      });
      expect(wrapper.findAll('fieldset')[2]!.text()).toContain(
        'must have required property variant',
      );
      const list = wrapper.findAll('fieldset')[1]!;
      expect(list.findAll(':scope > [role="alert"]').map((e) => e.text())).toEqual([
        'must NOT have fewer than 1 items',
      ]);
      expect(wrapper.findAll('[role="alert"]')).toHaveLength(2);
    });
  });

  it('builds the case-individual form with a variant list', () => {
    setActivePinia(createPinia());
    // Its phenotype field loads the ontology list.
    installFakeApi(() => json([]));
    const wrapper = mount(StructuredBodyEditor, {
      props: { profile: caseIndividualProfile, modelValue: { case: 'P1', variants: [{}] } },
    });
    expect(wrapper.find('input[name="case"]').attributes('required')).toBeDefined();
    expect(wrapper.find('textarea[name="diseaseAssertion"]').exists()).toBe(true);
    expect(wrapper.find('input[role="combobox"][name="casePresentingHpos"]').exists()).toBe(true);
    expect(wrapper.find('[name="caseHpoFreeText"]').exists()).toBe(false);
    expect(wrapper.find('input[name="variants.0.variant"]').attributes('required')).toBeDefined();
    expect(wrapper.find('input[name="variants.0.clinVarId"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Add Variant');
  });

  it('links a fact to individuals on the page', async () => {
    setActivePinia(createPinia());
    const individual = (id: string, label: string): Annotation => ({
      '@context': 'http://www.w3.org/ns/anno.jsonld',
      id,
      type: 'Annotation',
      target: {
        source: 'https://example.org/a',
        selector: { type: 'TextQuoteSelector', exact: `${label} was a boy` },
      },
      body: { type: 'StructuredBody', profile: individualProfile.iri, value: { case: label } },
    });
    const store = useAnnotationsStore();
    store.upsert(individual('https://x.example/annotations/1', 'II-1'));
    store.upsert(individual('https://x.example/annotations/2', 'II-2'));

    const wrapper = mount(StructuredBodyEditor, {
      props: { profile: caseFamilyProfile, modelValue: { familyInfo: 'Father affected.' } },
    });
    const picker = () => wrapper.find('select[name="individuals"]');
    expect(
      picker()
        .findAll('option')
        .map((o) => o.text()),
    ).toEqual(['Add annotation…', 'II-1', 'II-2']);
    expect(picker().findAll('option')[2]?.attributes('title')).toBe('II-2 was a boy');
    await picker().setValue('https://x.example/annotations/2');
    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as JsonValue;
    expect(emitted).toEqual({
      familyInfo: 'Father affected.',
      individuals: ['https://x.example/annotations/2'],
    });
    await wrapper.setProps({ modelValue: emitted });
    expect(wrapper.findAll('.chip').map((c) => c.text().replace(/\s+/g, ' '))).toEqual(['II-2 ×']);
    expect(
      picker()
        .findAll('option')
        .map((o) => o.text()),
    ).toEqual(['Add annotation…', 'II-1']);
    await picker().setValue('https://x.example/annotations/1');
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toMatchObject({
      individuals: ['https://x.example/annotations/2', 'https://x.example/annotations/1'],
    });
    await wrapper.find('button[aria-label="Remove II-2"]').trigger('click');
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual({
      familyInfo: 'Father affected.',
    });
  });

  it('does not say that a linked individual is not on the page when loading has failed', async () => {
    setActivePinia(createPinia());
    installFakeApi(({ url }) =>
      url.pathname === '/x/search' ? problem(503, 'Service Unavailable') : undefined,
    );
    await useAnnotationsStore().load(['https://example.org/article']);
    const value = { individuals: ['https://x.example/annotations/9'] };
    const editor = mount(StructuredBodyEditor, {
      props: { profile: caseFamilyProfile, modelValue: value },
    });
    expect(editor.find('.chip').text()).toMatch(/^Not loaded\s+×$/);
    installFakeApi(({ url }) =>
      url.pathname === '/x/profiles'
        ? json([{ ...caseFamilyProfile, builtin: true, enabled: true }])
        : undefined,
    );
    await useProfilesStore().load();
    const view = mount(StructuredBodyView, {
      props: { body: { type: 'StructuredBody', profile: caseFamilyProfile.iri, value } },
    });
    expect(view.text()).toContain('not loaded');
    expect(view.text()).not.toContain('not on this page');
  });

  it('looks through the annotations once for the labels of all links shown', async () => {
    setActivePinia(createPinia());
    installFakeApi(({ url }) =>
      url.pathname === '/x/profiles'
        ? json([{ ...caseFamilyProfile, builtin: true, enabled: true }])
        : undefined,
    );
    await useProfilesStore().load();
    const store = useAnnotationsStore();
    let reads = 0;
    const id = 'https://x.example/annotations/1';
    const individual = (name: string) => ({
      id,
      type: 'Annotation',
      target: 'https://example.org/article',
      get body() {
        reads++;
        return { type: 'StructuredBody', profile: individualProfile.iri, value: { case: name } };
      },
    });
    store.upsert(individual('II-1') as never);
    const body = {
      type: 'StructuredBody' as const,
      profile: caseFamilyProfile.iri,
      value: { individuals: [id] },
    };
    const first = mount(StructuredBodyView, { props: { body } });
    expect(first.text()).toContain('II-1');
    const once = reads;
    expect(once).toBeGreaterThan(0);
    for (let i = 0; i < 5; i++) mount(StructuredBodyView, { props: { body } });
    expect(reads).toBe(once);
    store.upsert(individual('II-2') as never);
    await flushPromises();
    expect(first.text()).toContain('II-2');
  });

  it('keeps a link to an individual that is not loaded', () => {
    setActivePinia(createPinia());
    const wrapper = mount(StructuredBodyEditor, {
      props: {
        profile: caseFamilyProfile,
        modelValue: { individuals: ['https://x.example/annotations/9'] },
      },
    });
    const chip = wrapper.find('.chip');
    expect(chip.text()).toMatch(/^Not on this page\s+×$/);
    expect(chip.classes()).toContain('missing');
  });
});
