import { mount } from '@vue/test-utils';
import { expect, it } from 'vitest';
import { nextTick, shallowRef } from 'vue';
import { GUEST_KEY, type Guest } from '../guest';
import { createFakeGuest } from '../guest/fake';
import DisclosurePrompt from './DisclosurePrompt.vue';

it('counts up without changing anything that is read out', async () => {
  const offer = (count: number): Guest['disclosures']['value'] => [
    { pageOrigin: 'https://mirror.test', source: 'publisher.test', hidden: count, sent: count + 5 },
  ];
  const disclosures = shallowRef(offer(2));
  const wrapper = mount(DisclosurePrompt, {
    global: { provide: { [GUEST_KEY as symbol]: { ...createFakeGuest(), disclosures } } },
  });
  const text = () => wrapper.get('p').text().replace(/\s+/g, ' ');
  const readOut = () => {
    const copy = wrapper.get('section').element.cloneNode(true) as Element;
    for (const quiet of copy.querySelectorAll('[aria-live="off"]')) quiet.remove();
    return copy.textContent;
  };
  expect(text()).toMatch(/^2 annotations here were made on/);
  const before = readOut();
  disclosures.value = offer(40);
  await nextTick();
  expect(text()).toMatch(/^40 annotations here were made on/);
  expect(readOut()).toBe(before);
  disclosures.value = offer(1);
  await nextTick();
  expect(text()).toMatch(/^1 annotation here was made on/);
});

it('says how many quotes are sent when that is more than are missing', async () => {
  const offer = { pageOrigin: 'https://cdn.test', source: 'publisher.test', hidden: 1 };
  const disclosures = shallowRef([{ ...offer, sent: 500 }]);
  const wrapper = mount(DisclosurePrompt, {
    global: { provide: { [GUEST_KEY as symbol]: { ...createFakeGuest(), disclosures } } },
  });
  const text = () => wrapper.text().replace(/\s+/g, ' ');
  expect(text()).toContain('1 annotation here was made on publisher.test');
  expect(text()).toContain(
    'This sends cdn.test the quoted text of all 500 annotations made on publisher.test',
  );
  disclosures.value = [{ ...offer, sent: 1 }];
  await nextTick();
  expect(text()).toContain('This sends their quoted text to cdn.test.');
});
