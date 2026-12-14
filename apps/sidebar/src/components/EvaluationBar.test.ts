import type { Annotation, Evaluation, EvaluationSummary } from '@anncur/api-client';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { TooltipProvider } from 'reka-ui';
import { beforeEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { setUserManagerFactory, useAuthStore } from '../auth/store';
import { forgetCurrentUser } from '../current-user';
import { useAnnotationsStore } from '../stores/annotations';
import { installFakeApi, json, problem, type FakeApi } from '../test/fake-api';
import { fakeUser, stubUserManager } from '../test/stub-user-manager';
import EvaluationBar from './EvaluationBar.vue';

const PAGE = 'https://example.org/article';
const ID = '00000001-0000-4000-8000-000000000000';
const IRI = `https://annotations.test/annotations/${ID}`;
const ME = 'https://annotations.test/x/users/7';
const AUTHOR = 'https://annotations.test/x/users/8';
const PATH = `/x/annotations/${ID}/evaluations`;

const annotation = (creator = AUTHOR): Annotation => ({
  '@context': 'http://www.w3.org/ns/anno.jsonld',
  id: IRI,
  type: 'Annotation',
  creator: { id: creator, type: 'Person', name: 'Ann Author' },
  target: PAGE,
});

function evaluation(
  name: string,
  verdict: Evaluation['verdict'],
  extra: Partial<Evaluation> = {},
): Evaluation {
  return {
    evaluator: { id: name, displayName: name },
    verdict,
    annotationVersion: 1,
    stale: false,
    created: '2026-12-01T08:00:00Z',
    modified: '2026-12-01T08:00:00Z',
    ...extra,
  };
}

/** The server's side: what everyone has said, with `mine` being the signed-in reader's. */
function summarize(items: Evaluation[], mine?: Evaluation): EvaluationSummary {
  const summary: EvaluationSummary = {
    current: { agree: 0, disagree: 0 },
    stale: { agree: 0, disagree: 0 },
  };
  for (const e of items) summary[e.stale ? 'stale' : 'current'][e.verdict] += 1;
  if (mine) summary.mine = mine;
  return summary;
}

/** A response held back until the test lets it go. */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('EvaluationBar', () => {
  let api: FakeApi;
  let others: Evaluation[];
  let mine: Evaluation | undefined;
  let hold: Promise<void> | undefined;
  /** Holds the next read of the list, which answers with what was true when it was asked. */
  let holdRead: Promise<void> | undefined;
  let refuse = false;
  /** The annotation was edited, and another reader evaluated it, since the card was shown. */
  let edited = false;
  let failReads = false;
  let failWithdraw = false;
  /** `/x/me`, which says who is signed in, is failing. */
  let failMe = false;

  const list = () => {
    const items = [...(mine ? [mine] : []), ...others];
    return { summary: summarize(items, mine), items };
  };

  async function mountBar(options: { creator?: string; signedIn?: boolean } = {}) {
    setUserManagerFactory(() =>
      stubUserManager(options.signedIn === false ? null : fakeUser({ sub: 'alice' })),
    );
    await useAuthStore().init();
    const store = useAnnotationsStore();
    const subject = annotation(options.creator);
    store.upsert(subject, PAGE);
    if (list().items.length) await store.loadEvaluations(IRI);
    const wrapper = mount(
      () => h(TooltipProvider, () => h(EvaluationBar, { annotation: subject })),
      { attachTo: document.body },
    );
    await flushPromises();
    return wrapper;
  }

  const button = (wrapper: ReturnType<typeof mount>, name: string) =>
    wrapper.findAll('button').find((b) => (b.attributes('aria-label') ?? b.text()) === name);

  beforeEach(() => {
    document.body.innerHTML = '';
    setActivePinia(createPinia());
    forgetCurrentUser();
    others = [];
    mine = undefined;
    hold = undefined;
    holdRead = undefined;
    refuse = false;
    edited = false;
    failReads = false;
    failWithdraw = false;
    failMe = false;
    api = installFakeApi(async ({ method, url, body }) => {
      const path = url.pathname;
      if (path === '/x/me') return failMe ? problem(503, 'Service Unavailable') : json({ iri: ME });
      if (path === PATH && method === 'GET') {
        const answer = list();
        const held = holdRead;
        holdRead = undefined;
        await held;
        if (failReads) return problem(503, 'Service Unavailable');
        return json(answer);
      }
      if (path === `${PATH}/mine` && method === 'PUT') {
        await hold;
        if (refuse) return problem(403, 'Forbidden', 'you cannot evaluate your own annotation');
        if (edited) {
          others = [...others, evaluation('Carol Curator', 'agree')];
          return problem(409, 'Conflict', 'the annotation has changed since you saw it');
        }
        const input = body as { verdict: Evaluation['verdict']; comment?: string };
        mine = evaluation('Alice Annotator', input.verdict, {
          ...(input.comment ? { comment: input.comment } : {}),
        });
        return json(mine);
      }
      if (path === `${PATH}/mine` && method === 'DELETE') {
        if (failWithdraw) return problem(503, 'Service Unavailable');
        mine = undefined;
        return new Response(null, { status: 204 });
      }
      return problem(404, 'Not Found');
    });
  });

  it('gives a verdict, shows it as pressed, and withdraws it when pressed again', async () => {
    const wrapper = await mountBar();
    const agree = button(wrapper, 'Agree')!;
    expect(agree.attributes('aria-pressed')).toBe('false');
    await agree.trigger('click');
    await flushPromises();
    expect(api.calls.find((c) => c.method === 'PUT')?.body).toEqual({ verdict: 'agree' });
    expect(button(wrapper, 'Agree')!.attributes('aria-pressed')).toBe('true');
    expect(wrapper.text()).toContain('1 agree, 0 disagree');

    await button(wrapper, 'Agree')!.trigger('click');
    await flushPromises();
    expect(api.calls.some((c) => c.method === 'DELETE')).toBe(true);
    expect(button(wrapper, 'Agree')!.attributes('aria-pressed')).toBe('false');
    expect(wrapper.text()).toContain('0 agree, 0 disagree');
  });

  it('offers a comment after disagreeing, and saves it with the verdict', async () => {
    const wrapper = await mountBar();
    expect(wrapper.find('textarea').exists()).toBe(false);
    await button(wrapper, 'Disagree')!.trigger('click');
    await flushPromises();
    const field = wrapper.get('textarea');
    expect(wrapper.get(`label[for="${field.attributes('id')}"]`).text()).toBe(
      'Why you disagree (optional)',
    );
    await field.setValue('  The variant is on the other transcript.  ');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(api.calls.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({
      verdict: 'disagree',
      comment: 'The variant is on the other transcript.',
    });
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(button(wrapper, 'Change comment')).toBeDefined();
  });

  it('does not ask for a comment after agreeing, but allows one', async () => {
    const wrapper = await mountBar();
    await button(wrapper, 'Agree')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
    await button(wrapper, 'Add comment')!.trigger('click');
    expect(wrapper.find('textarea').exists()).toBe(true);
  });

  it('takes no second verdict while the first is being saved', async () => {
    const held = gate();
    hold = held.opened;
    const wrapper = await mountBar();
    await button(wrapper, 'Agree')!.trigger('click');
    await flushPromises();
    expect(button(wrapper, 'Agree')!.attributes('disabled')).toBeDefined();
    expect(button(wrapper, 'Disagree')!.attributes('disabled')).toBeDefined();
    held.open();
    await flushPromises();
    expect(button(wrapper, 'Disagree')!.attributes('disabled')).toBeUndefined();
    expect(api.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  it('lists who evaluated, with comments, and marks those of an earlier version', async () => {
    others = [
      evaluation('Bob Reviewer', 'disagree', { comment: 'Check the zygosity.' }),
      evaluation('Carol Curator', 'agree', { stale: true }),
    ];
    const wrapper = await mountBar();
    expect(wrapper.text()).toContain('1 agreed with an earlier version');
    const toggle = button(wrapper, '2 evaluations')!;
    expect(toggle.attributes('aria-expanded')).toBe('false');
    await toggle.trigger('click');
    await flushPromises();
    expect(button(wrapper, '2 evaluations')!.attributes('aria-expanded')).toBe('true');
    const rows = wrapper.get('ul[aria-label="Who evaluated"]').findAll('li');
    expect(rows.map((r) => r.text().replace(/\s+/g, ' '))).toEqual([
      expect.stringMatching(/^Bob Reviewer disagrees .*Check the zygosity\.$/),
      expect.stringMatching(/^Carol Curator agreed with an earlier version /),
    ]);
  });

  it("shows another reader's changed comment in the open list, though the counts are the same", async () => {
    others = [evaluation('Bob Reviewer', 'disagree', { comment: 'Check the zygosity.' })];
    const wrapper = await mountBar();
    await button(wrapper, '1 evaluation')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('ul[aria-label="Who evaluated"]').text()).toContain('Check the zygosity.');

    others = [evaluation('Bob Reviewer', 'disagree', { comment: 'Compound heterozygous.' })];
    const before = api.calls.length;
    useAnnotationsStore().applyEvent('evaluated', ID, annotation(), PAGE, list().summary);
    await flushPromises();
    expect(wrapper.get('ul[aria-label="Who evaluated"]').text()).toContain(
      'Compound heterozygous.',
    );
    // One reload for the event, and none set off by the reload itself.
    expect(api.calls.length - before).toBe(1);
  });

  it('shows the latest comment when consecutive events reload the open list out of order', async () => {
    others = [evaluation('Bob Reviewer', 'disagree', { comment: 'First.' })];
    const wrapper = await mountBar();
    await button(wrapper, '1 evaluation')!.trigger('click');
    await flushPromises();

    const slow = gate();
    holdRead = slow.opened;
    others = [evaluation('Bob Reviewer', 'disagree', { comment: 'Second.' })];
    const store = useAnnotationsStore();
    store.applyEvent('evaluated', ID, annotation(), PAGE, list().summary);
    await flushPromises();
    others = [evaluation('Bob Reviewer', 'disagree', { comment: 'Third.' })];
    store.applyEvent('evaluated', ID, annotation(), PAGE, list().summary);
    await flushPromises();
    slow.open();
    await flushPromises();
    expect(wrapper.get('ul[aria-label="Who evaluated"]').text()).toContain('Third.');
  });

  it('asks a reader whose verdict is stale to choose again, and renews it', async () => {
    mine = evaluation('Alice Annotator', 'agree', { stale: true });
    const wrapper = await mountBar();
    expect(button(wrapper, 'Agree')!.attributes('aria-pressed')).toBe('false');
    expect(wrapper.text()).toContain('You agreed before the last edit');
    await button(wrapper, 'Agree')!.trigger('click');
    await flushPromises();
    expect(api.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    expect(api.calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(button(wrapper, 'Agree')!.attributes('aria-pressed')).toBe('true');
    expect(wrapper.text()).not.toContain('before the last edit');
  });

  it('lets a reader withdraw a stale verdict directly', async () => {
    others = [evaluation('Bob Reviewer', 'disagree', { stale: true })];
    mine = evaluation('Alice Annotator', 'agree', { stale: true });
    const wrapper = await mountBar();
    expect(wrapper.text()).toContain('1 agreed and 1 disagreed with an earlier version');
    await button(wrapper, 'Withdraw your verdict')!.trigger('click');
    await flushPromises();
    expect(api.calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(api.calls.some((c) => c.method === 'DELETE')).toBe(true);
    expect(wrapper.text()).toContain('1 disagreed with an earlier version');
    expect(wrapper.text()).not.toContain('agreed and');
    expect(button(wrapper, 'Withdraw your verdict')).toBeUndefined();
  });

  it('shows the creator the counts of their own annotation, without the buttons', async () => {
    others = [evaluation('Bob Reviewer', 'agree')];
    const wrapper = await mountBar({ creator: ME });
    expect(button(wrapper, 'Agree')).toBeUndefined();
    expect(wrapper.text()).toContain('1 agree, 0 disagree');
    expect(button(wrapper, '1 evaluation')).toBeDefined();
  });

  it('shows nothing on an annotation nobody evaluated to its creator', async () => {
    const own = await mountBar({ creator: ME });
    expect(own.find('[role="group"]').exists()).toBe(false);
  });

  it('shows nothing on an annotation nobody evaluated to a signed-out reader', async () => {
    const anonymous = await mountBar({ signedIn: false });
    expect(anonymous.find('[role="group"]').exists()).toBe(false);
  });

  it('shows a signed-out reader the counts only', async () => {
    others = [evaluation('Bob Reviewer', 'disagree')];
    const wrapper = await mountBar({ signedIn: false });
    expect(button(wrapper, 'Disagree')).toBeUndefined();
    expect(wrapper.text()).toContain('0 agree, 1 disagree');
  });

  it('offers the buttons once it learns who is signed in, after failing to at first', async () => {
    failMe = true;
    setUserManagerFactory(() => stubUserManager(fakeUser({ sub: 'alice' })));
    await useAuthStore().init();
    const subject = annotation();
    useAnnotationsStore().upsert(subject, PAGE);
    const wrapper = mount(
      () => h(TooltipProvider, () => h(EvaluationBar, { annotation: subject, retryMs: 10 })),
      { attachTo: document.body },
    );
    await flushPromises();
    expect(button(wrapper, 'Agree')).toBeUndefined();

    failMe = false;
    await new Promise((resolve) => setTimeout(resolve, 40));
    await flushPromises();
    expect(button(wrapper, 'Agree')).toBeDefined();
    wrapper.unmount();
  });

  it('drops an unsaved draft when the verdict changes, and keeps it when the change fails', async () => {
    const wrapper = await mountBar();
    await button(wrapper, 'Disagree')!.trigger('click');
    await flushPromises();
    await wrapper.get('textarea').setValue('Draft for disagreeing.');

    refuse = true;
    await button(wrapper, 'Agree')!.trigger('click');
    await flushPromises();
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe(
      'Draft for disagreeing.',
    );
    expect(wrapper.text()).toContain('Why you disagree');

    refuse = false;
    await button(wrapper, 'Agree')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(api.calls.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({ verdict: 'agree' });
  });

  it('keeps an unsaved draft when withdrawing the verdict fails, and drops it once withdrawn', async () => {
    const wrapper = await mountBar();
    await button(wrapper, 'Disagree')!.trigger('click');
    await flushPromises();
    await wrapper.get('textarea').setValue('Wrong transcript.');

    failWithdraw = true;
    await button(wrapper, 'Disagree')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('Service Unavailable');
    expect(button(wrapper, 'Disagree')!.attributes('aria-pressed')).toBe('true');
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe(
      'Wrong transcript.',
    );

    failWithdraw = false;
    await button(wrapper, 'Disagree')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
    // Nor does the draft come back with the next verdict.
    await button(wrapper, 'Agree')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
  });

  it('reports a refusal and leaves the verdict as it was', async () => {
    refuse = true;
    const wrapper = await mountBar();
    await button(wrapper, 'Agree')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('your own annotation');
    expect(button(wrapper, 'Agree')!.attributes('aria-pressed')).toBe('false');
  });

  it('keeps the error of a refused verdict while the open list reloads', async () => {
    others = [evaluation('Bob Reviewer', 'disagree')];
    const wrapper = await mountBar();
    await button(wrapper, '1 evaluation')!.trigger('click');
    await flushPromises();
    edited = true;
    await button(wrapper, 'Agree')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('ul[aria-label="Who evaluated"]').text()).toContain('Carol Curator');
    expect(wrapper.get('[role="alert"]').text()).toContain('has changed since you saw it');
  });

  it('treats a verdict as saved when the reload after it fails', async () => {
    const wrapper = await mountBar();
    failReads = true;
    await button(wrapper, 'Disagree')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.find('textarea').exists()).toBe(true);
  });

  it('keeps a draft comment when the annotation is edited while it is written', async () => {
    const wrapper = await mountBar();
    await button(wrapper, 'Disagree')!.trigger('click');
    await flushPromises();
    await wrapper.get('textarea').setValue('Wrong transcript.');

    mine = { ...mine!, stale: true };
    useAnnotationsStore().applyEvent('updated', ID, annotation(), PAGE, list().summary);
    await flushPromises();
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe(
      'Wrong transcript.',
    );
    expect(wrapper.text()).toContain('You disagreed before the last edit');
    expect(button(wrapper, 'Save comment')!.attributes('disabled')).toBeDefined();

    await button(wrapper, 'Disagree')!.trigger('click');
    await flushPromises();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(api.calls.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({
      verdict: 'disagree',
      comment: 'Wrong transcript.',
    });
  });
});
