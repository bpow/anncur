import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { API_KEY } from '../api/client';
import { fakeApi, gate, json, noContent, problem } from '../test/fake-api';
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

  describe('for a reader who may evaluate', () => {
    const ME = '44444444-4444-4444-8444-444444444444';
    type Row = ReturnType<typeof evaluation>;
    const SHOWN = '2026-12-01T07:00:00.000Z';

    /** A server holding one annotation's evaluations; `mine` is the reader's own. */
    function mountEvaluable(start: { others?: Row[]; mine?: Row } = {}) {
      const slow = gate();
      const state = {
        others: start.others ?? [],
        mine: start.mine,
        modified: SHOWN,
        failReads: false,
        failWithdraw: false,
      };
      const api = fakeApi(async ({ method, url, body }) => {
        if (!url.pathname.startsWith(`/x/annotations/${ID}/evaluations`)) return undefined;
        if (method === 'PUT') {
          await slow.wait();
          const input = body as { verdict: string; comment?: string; annotationModified?: string };
          if (input.annotationModified !== state.modified) return problem(409, 'Conflict');
          state.mine = evaluation(ME, 'Alice Annotator', input.verdict, {
            ...(input.comment ? { comment: input.comment } : {}),
          });
          return json(state.mine);
        }
        if (method === 'DELETE') {
          if (state.failWithdraw) return problem(503, 'Service Unavailable');
          state.mine = undefined;
          return noContent();
        }
        if (state.failReads) return problem(503, 'Service Unavailable');
        const items = [...(state.mine ? [state.mine] : []), ...state.others];
        const summary = {
          current: { agree: 0, disagree: 0 },
          stale: { agree: 0, disagree: 0 },
          ...(state.mine ? { mine: state.mine } : {}),
        };
        for (const e of items) {
          summary[e.stale ? 'stale' : 'current'][e.verdict as 'agree' | 'disagree'] += 1;
        }
        return json({ summary, items });
      });
      const wrapper = mount(EvaluationList, {
        props: { annotationId: ID, canEvaluate: true, annotationModified: SHOWN },
        global: { provide: { [API_KEY as symbol]: api.client } },
        attachTo: document.body,
      });
      const button = (name: string) => wrapper.findAll('button').find((b) => b.text() === name);
      return { wrapper, api, slow, button, state };
    }

    it('gives a verdict, shows it as pressed, and withdraws it when pressed again', async () => {
      const { wrapper, api, button } = mountEvaluable();
      await flushPromises();
      expect(button('Agree')?.attributes('aria-pressed')).toBe('false');
      await button('Agree')?.trigger('click');
      await flushPromises();
      expect(api.calls.find((c) => c.method === 'PUT')?.body).toEqual({
        verdict: 'agree',
        annotationModified: SHOWN,
      });
      expect(button('Agree')?.attributes('aria-pressed')).toBe('true');
      expect(wrapper.text()).toContain('1 agree, 0 disagree');
      expect(wrapper.find('textarea').exists()).toBe(false);

      await button('Agree')?.trigger('click');
      await flushPromises();
      expect(api.calls.some((c) => c.method === 'DELETE')).toBe(true);
      expect(button('Agree')?.attributes('aria-pressed')).toBe('false');
      expect(wrapper.text()).toContain('Nobody has evaluated this annotation.');
    });

    it('offers a comment after disagreeing, and saves it with the verdict', async () => {
      const { wrapper, api, button } = mountEvaluable();
      await flushPromises();
      await button('Disagree')?.trigger('click');
      await flushPromises();
      const field = wrapper.get('textarea');
      expect(wrapper.get(`label[for="${field.attributes('id')}"]`).text()).toBe(
        'Why you disagree (optional)',
      );
      await field.setValue(' Wrong transcript. ');
      await wrapper.get('form').trigger('submit');
      await flushPromises();
      expect(api.calls.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({
        verdict: 'disagree',
        comment: 'Wrong transcript.',
        annotationModified: SHOWN,
      });
      expect(wrapper.find('textarea').exists()).toBe(false);
      expect(button('Change comment')).toBeDefined();
      expect(wrapper.get('ul[aria-label="Who evaluated"]').text()).toContain('Wrong transcript.');
    });

    it('refuses a verdict on an annotation edited since it was shown, and asks for a reload', async () => {
      const { wrapper, button, state } = mountEvaluable();
      await flushPromises();
      state.modified = '2026-12-02T09:00:00.000Z';
      await button('Agree')?.trigger('click');
      await flushPromises();
      expect(wrapper.get('[role="alert"]').text()).toContain('Conflict');
      expect(button('Agree')?.attributes('aria-pressed')).toBe('false');
      expect(wrapper.emitted('changed')).toHaveLength(1);
    });

    it('drops an unsaved draft when the verdict changes, and keeps it when the change fails', async () => {
      const { wrapper, api, button, state } = mountEvaluable();
      await flushPromises();
      await button('Disagree')?.trigger('click');
      await flushPromises();
      await wrapper.get('textarea').setValue('Draft for disagreeing.');

      const shown = state.modified;
      state.modified = '2026-12-02T09:00:00.000Z';
      await button('Agree')?.trigger('click');
      await flushPromises();
      expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe(
        'Draft for disagreeing.',
      );
      expect(wrapper.text()).toContain('Why you disagree');

      state.modified = shown;
      await button('Agree')?.trigger('click');
      await flushPromises();
      expect(wrapper.find('textarea').exists()).toBe(false);
      expect(api.calls.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({
        verdict: 'agree',
        annotationModified: SHOWN,
      });
    });

    it('keeps an unsaved draft when withdrawing the verdict fails, and drops it once withdrawn', async () => {
      const { wrapper, button, state } = mountEvaluable();
      await flushPromises();
      await button('Disagree')?.trigger('click');
      await flushPromises();
      await wrapper.get('textarea').setValue('Wrong transcript.');

      state.failWithdraw = true;
      await button('Disagree')?.trigger('click');
      await flushPromises();
      expect(wrapper.get('[role="alert"]').text()).toContain('Service Unavailable');
      expect(button('Disagree')?.attributes('aria-pressed')).toBe('true');
      expect(wrapper.get('textarea').element.value).toBe('Wrong transcript.');

      state.failWithdraw = false;
      await button('Disagree')?.trigger('click');
      await flushPromises();
      expect(wrapper.find('textarea').exists()).toBe(false);
      // Nor does the draft come back with the next verdict.
      await button('Agree')?.trigger('click');
      await flushPromises();
      expect(wrapper.find('textarea').exists()).toBe(false);
    });

    it('keeps a draft comment when the annotation is edited while it is written', async () => {
      const { wrapper, api, button, state } = mountEvaluable();
      await flushPromises();
      await button('Disagree')?.trigger('click');
      await flushPromises();
      await wrapper.get('textarea').setValue('Wrong transcript.');

      // The author edits: saving is refused, and the reader's verdict is now of an earlier version.
      state.modified = '2026-12-02T09:00:00.000Z';
      state.mine = { ...(state.mine as Row), stale: true };
      await wrapper.get('form').trigger('submit');
      await flushPromises();
      expect(wrapper.get('textarea').element.value).toBe('Wrong transcript.');
      expect(button('Save comment')?.attributes('disabled')).toBeDefined();

      // The page reloads the annotation; the verdict given again, the draft is still there to save.
      await wrapper.setProps({ annotationModified: state.modified });
      await button('Disagree')?.trigger('click');
      await flushPromises();
      expect(wrapper.get('textarea').element.value).toBe('Wrong transcript.');
      await wrapper.get('form').trigger('submit');
      await flushPromises();
      expect(api.calls.filter((c) => c.method === 'PUT').at(-1)?.body).toMatchObject({
        verdict: 'disagree',
        comment: 'Wrong transcript.',
      });
      expect(wrapper.find('textarea').exists()).toBe(false);
    });

    it('treats a verdict as saved, and keeps the buttons, when the reload after it fails', async () => {
      const { wrapper, button, state } = mountEvaluable({
        others: [evaluation(BOB, 'Bob Reviewer', 'disagree')],
      });
      await flushPromises();
      state.failReads = true;
      await button('Agree')?.trigger('click');
      await flushPromises();
      expect(button('Agree')?.attributes('aria-pressed')).toBe('true');
      expect(wrapper.text()).toContain('1 agree, 1 disagree');
      expect(wrapper.get('ul[aria-label="Who evaluated"]').findAll('li')).toHaveLength(2);
      expect(wrapper.get('[role="status"]').text()).toContain('could not be refreshed');
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);

      // Withdrawing works from there, and a read that succeeds clears the note.
      state.failReads = false;
      await button('Agree')?.trigger('click');
      await flushPromises();
      expect(button('Agree')?.attributes('aria-pressed')).toBe('false');
      expect(wrapper.text()).toContain('0 agree, 1 disagree');
      expect(wrapper.find('[role="status"]').exists()).toBe(false);
    });

    it('takes no verdict while the annotation is reloading', async () => {
      const { wrapper, button } = mountEvaluable();
      await flushPromises();
      await wrapper.setProps({ annotationPending: true });
      expect(button('Agree')?.attributes('disabled')).toBeDefined();
      expect(button('Disagree')?.attributes('disabled')).toBeDefined();
      await wrapper.setProps({ annotationPending: false });
      expect(button('Agree')?.attributes('disabled')).toBeUndefined();
    });

    it('takes no second verdict while the first is being saved', async () => {
      const { api, slow, button } = mountEvaluable();
      await flushPromises();
      slow.close();
      await button('Agree')?.trigger('click');
      await flushPromises();
      expect(button('Agree')?.attributes('disabled')).toBeDefined();
      expect(button('Disagree')?.attributes('disabled')).toBeDefined();
      slow.open();
      await flushPromises();
      expect(button('Disagree')?.attributes('disabled')).toBeUndefined();
      expect(api.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    });

    it('asks a reader whose verdict is stale to choose again, and renews it', async () => {
      const { wrapper, api, button } = mountEvaluable({
        mine: evaluation(ME, 'Alice Annotator', 'agree', { stale: true }),
      });
      await flushPromises();
      expect(button('Agree')?.attributes('aria-pressed')).toBe('false');
      expect(wrapper.text()).toContain('You agreed before the last edit');
      await button('Agree')?.trigger('click');
      await flushPromises();
      expect(api.calls.some((c) => c.method === 'DELETE')).toBe(false);
      expect(button('Agree')?.attributes('aria-pressed')).toBe('true');
    });

    it('lets a reader withdraw a stale verdict directly', async () => {
      const { wrapper, api, button } = mountEvaluable({
        others: [evaluation(BOB, 'Bob Reviewer', 'disagree', { stale: true })],
        mine: evaluation(ME, 'Alice Annotator', 'agree', { stale: true }),
      });
      await flushPromises();
      expect(wrapper.text()).toContain('1 agreed and 1 disagreed with an earlier version');
      await button('Withdraw your verdict')?.trigger('click');
      await flushPromises();
      expect(api.calls.some((c) => c.method === 'PUT')).toBe(false);
      expect(api.calls.some((c) => c.method === 'DELETE')).toBe(true);
      expect(wrapper.text()).toContain('1 disagreed with an earlier version');
      expect(button('Withdraw your verdict')).toBeUndefined();
    });
  });

  it('offers no buttons to a reader who may not evaluate', async () => {
    const wrapper = mountList(
      json({
        summary: { current: { agree: 1, disagree: 0 }, stale: { agree: 0, disagree: 0 } },
        items: [evaluation(BOB, 'Bob Reviewer', 'agree')],
      }),
    );
    await flushPromises();
    expect(wrapper.findAll('button')).toHaveLength(0);
  });
});
