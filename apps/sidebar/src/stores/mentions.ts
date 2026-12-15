/**
 * Where the page names an individual, drawn in the page so a curator can check which passages
 * were taken to be about whom (ADR 0052). One individual at a time. The places are found in the
 * text the guest reports, by the same rule the suggestion pipeline uses, and sent to the guest
 * as anchor requests in the `mention` style: selectors into the page's own text and nothing else.
 */
import { findMentions } from '@anncur/extract';
import { describeRange, utf16ToCodePoint, type JsonValue } from '@anncur/model';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { AnchorRequest, Guest } from '../guest';
import { scopeKey, targetOf } from './suggestions';

/** More than this is drawn as the first so many: a name that common is better fixed than shown. */
export const MAX_MENTIONS = 300;

/** The names of an individual's body: its label, then its aliases. */
export function namesOf(
  value: JsonValue | undefined,
  label = 'case',
  aliases = 'aliases',
): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
  const first = value[label];
  const rest = value[aliases];
  return [
    ...(typeof first === 'string' ? [first] : []),
    ...(Array.isArray(rest) ? rest.filter((a): a is string => typeof a === 'string') : []),
  ];
}

export const useMentionsStore = defineStore('mentions', () => {
  /** Whose mentions are shown, and how many were found; undefined when none are. */
  const shown = ref<{ owner: string; count: number; drawn: number }>();
  /** Set while the page's text is being read. */
  const pending = ref<string>();
  /** Why the last attempt for `owner` failed. */
  const error = ref<{ owner: string; message: string }>();
  let ids: string[] = [];

  function hide(guest: Guest): void {
    if (ids.length) guest.unanchor(ids);
    ids = [];
    shown.value = undefined;
  }

  async function show(
    guest: Guest,
    owner: string,
    names: readonly string[],
    documentUri: string,
  ): Promise<void> {
    hide(guest);
    error.value = undefined;
    pending.value = owner;
    try {
      const scopes = await guest.requestText(documentUri);
      if (pending.value !== owner) return;
      if (!scopes) throw new Error('This page cannot report its text.');
      const requests: AnchorRequest[] = [];
      let found = 0;
      for (const scope of scopes) {
        for (const name of new Set(names)) {
          for (const m of findMentions(scope.text, name)) {
            found++;
            if (requests.length >= MAX_MENTIONS) continue;
            const range = {
              start: utf16ToCodePoint(scope.text, m.start),
              end: utf16ToCodePoint(scope.text, m.end),
            };
            requests.push({
              id: `mention:${requests.length + 1}`,
              style: 'mention',
              target: targetOf(documentUri, {
                scope: scopeKey(scope),
                selectors: describeRange(scope.text, range),
              }),
            });
          }
        }
      }
      ids = requests.map((r) => r.id);
      if (requests.length) guest.anchor(requests, documentUri);
      shown.value = { owner, count: found, drawn: requests.length };
    } catch (err) {
      if (pending.value === owner) {
        error.value = { owner, message: err instanceof Error ? err.message : String(err) };
      }
    } finally {
      if (pending.value === owner) pending.value = undefined;
    }
  }

  async function toggle(
    guest: Guest,
    owner: string,
    names: readonly string[],
    documentUri: string,
  ): Promise<void> {
    if (shown.value?.owner === owner || pending.value === owner) {
      pending.value = undefined;
      hide(guest);
      return;
    }
    await show(guest, owner, names, documentUri);
  }

  return { shown, pending, error, show, hide, toggle };
});
