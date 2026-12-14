import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { API_KEY } from '../api/client';
import { fakeApi, json, problem } from '../test/fake-api';
import EvaluationList from './EvaluationList.vue';

const ID = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const CAROL = '33333333-3333-4333-8333-333333333333';

const evaluation = (id: string, displayName: string, verdict: string, extra = {}) => ({
  evaluator: { id, displayName },
  verdict,
  annotationVersion: 1,
  stale: false,
  created: '2026-12-01T08:00:00Z',
  modified: '2026-12-01T08:00:00Z',
  ...extra,
});

function mountList(response: Response) {
  const api = fakeApi(({ url }) =>
    url.pathname === `/x/annotations/${ID}/evaluations` ? response : undefined,
  );
  return mount(EvaluationList, {
    props: { annotationId: ID },
    global: { provide: { [API_KEY as symbol]: api.client } },
  });
}

describe('EvaluationList', () => {
  it('lists who evaluated, with comments, and marks those of an earlier version', async () => {
    const wrapper = mountList(
      json({
        summary: { current: { agree: 0, disagree: 1 }, stale: { agree: 1, disagree: 0 } },
        items: [
          evaluation(BOB, 'Bob Reviewer', 'disagree', { comment: 'Check the zygosity.' }),
          evaluation(CAROL, 'Carol Curator', 'agree', { stale: true }),
        ],
      }),
    );
    await flushPromises();
    expect(wrapper.text()).toContain('0 agree, 1 disagree');
    expect(wrapper.text()).toContain('1 agreed with an earlier version');
    const rows = wrapper.get('ul[aria-label="Who evaluated"]').findAll('li');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.get('a').attributes('href')).toBe(`/users/${BOB}`);
    const text = rows.map((r) => r.text().replace(/\s+/g, ' '));
    expect(text[0]).toContain('Bob Reviewer disagrees');
    expect(text[0]).toContain('Check the zygosity.');
    expect(text[1]).toContain('Carol Curator agreed with an earlier version');
  });

  it('says so when nobody has evaluated the annotation', async () => {
    const wrapper = mountList(
      json({
        summary: { current: { agree: 0, disagree: 0 }, stale: { agree: 0, disagree: 0 } },
        items: [],
      }),
    );
    await flushPromises();
    expect(wrapper.text()).toBe('Nobody has evaluated this annotation.');
  });

  it('reports a failure to load', async () => {
    const wrapper = mountList(problem(500, 'Internal Server Error'));
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('Internal Server Error');
  });
});
