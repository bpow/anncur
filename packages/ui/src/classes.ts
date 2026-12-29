/**
 * Classes for the lists of options the apps build from Reka UI's autocomplete and combobox,
 * which daisyUI has no component for.
 */

/** A list of options under an input; place it in a `relative` parent. */
export const listbox =
  'absolute inset-x-0 top-full z-10 mt-0.5 max-h-64 overflow-y-auto rounded-box border border-base-300 bg-base-100 p-1 shadow-lg';

export const option =
  'cursor-pointer rounded-field px-2 py-1 text-sm data-disabled:cursor-default data-disabled:text-muted data-highlighted:bg-base-200';
