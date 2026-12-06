// The History page: the people in the family with their phones, and under them what everyone has
// done with the passes, for all of them or one person at a time. What is listed is worked out in
// history.ts; the family's phones, and the actions on them, are the Family screens' (familyui.ts).

import { $, h } from './dom';
import type { FamilyDevice, FamilyEngine } from './family/engine';
import { phoneJoined, phoneSeen } from './familytext';
import type { FamilyUi } from './familyui';
import { formatWhen } from './format';
import { activity, activityOf, members, memberSummary, type Activity, type Member } from './history';
import type { Pass } from './passes';

export interface HistoryUiDeps {
  passes: () => Pass[];
  /** The name of the person using this phone. */
  user: () => string;
  engine: () => FamilyEngine;
  /** The Family screens, once they are set up. */
  family: () => FamilyUi | null;
  /** The address of a pass's own page. */
  passHref: (id: string) => string;
}

export interface HistoryUi {
  /** The page has just been opened: start from the top, and fetch the family's phones afresh. */
  opened(): void;
  /** Draw the page from what is known now. */
  render(): void;
}

/** How many lines of history are shown at first, and how many more each "Show older" adds. */
export const HISTORY_PAGE = 50;

export function initHistoryUi(deps: HistoryUiDeps): HistoryUi {
  /** Whose history is shown: a person's name, or null for everyone's. */
  let filter: string | null = null;
  let limit = HISTORY_PAGE;

  function phoneItem(d: FamilyDevice, describedBy: string, now: number): HTMLElement {
    const remove = h('button', { type: 'button', class: 'btn compact danger', 'aria-describedby': describedBy, text: 'Remove' });
    remove.addEventListener('click', () => void deps.family()?.removePhone(d, remove));
    return h(
      'li',
      {},
      h('span', { class: 'phone-main' }, h('span', { class: 'phone-meta', text: phoneJoined(d) }), h('span', { class: 'phone-meta', text: phoneSeen(d, now) })),
      d.current ? h('span', { class: 'chip here', text: 'This phone' }) : remove,
    );
  }

  function memberItem(m: Member, index: number, inFamily: boolean, phonesKnown: boolean, now: number): HTMLElement {
    const nameId = `member-${index}`;
    const name = m.name || (m.phones.length === 1 ? 'Unnamed phone' : 'Unnamed phones');
    // Someone named in the history who has no phone here: they left, changed their name, or
    // their rides came over from another phone.
    const noPhone = inFamily && phonesKnown && m.phones.length === 0;
    return h(
      'li',
      { class: 'member' },
      h('span', { class: 'member-head' }, h('span', { class: 'phone-name', id: nameId, text: name }), ...(m.you ? [h('span', { class: 'chip here', text: 'You' })] : [])),
      // A phone nobody has named has done nothing that carries a name.
      ...(m.name ? [h('span', { class: 'phone-meta', text: memberSummary(m) })] : []),
      ...(noPhone ? [h('span', { class: 'phone-meta', text: 'No phone in the family' })] : []),
      ...(m.phones.length ? [h('ul', { class: 'member-phones', 'aria-labelledby': nameId }, ...m.phones.map((d) => phoneItem(d, nameId, now)))] : []),
    );
  }

  function activityItem(a: Activity): HTMLElement {
    const main = h(
      'span',
      { class: 'activity-main' },
      h('span', { class: 'activity-what' }, ...(a.who ? [h('span', { class: 'who', text: a.who }), ' '] : []), a.text),
      ...(a.pass ? [h('span', { class: 'activity-pass', text: a.pass.name })] : []),
    );
    const when = h('time', { datetime: new Date(a.at).toISOString(), text: formatWhen(a.at) });
    // A line about a pass leads to the pass.
    const row = a.pass ? h('a', { class: 'activity-row', href: deps.passHref(a.pass.id) }, main, when) : h('span', { class: 'activity-row' }, main, when);
    return h('li', { class: a.undone ? 'undone' : undefined }, row);
  }

  function filterButton(label: string, name: string | null): HTMLElement {
    const button = h('button', { type: 'button', class: 'filter-chip', 'aria-pressed': String(filter === name), text: label });
    button.addEventListener('click', () => {
      filter = name;
      limit = HISTORY_PAGE;
      render();
    });
    return button;
  }

  function render(): void {
    const now = Date.now();
    const state = deps.engine().status().state;
    const inFamily = state === 'active';
    const loaded = deps.family()?.phones() ?? { list: null, error: '' };
    const phones = inFamily ? loaded.list : null;
    const people = members({ passes: deps.passes(), phones, known: deps.engine().people(), user: deps.user() });

    // ----- the family's members -----
    $('member-list').replaceChildren(...people.map((m, i) => memberItem(m, i, inFamily, phones !== null, now)));
    $('history-invite').hidden = !inFamily;
    if (!inFamily) $('history-invite-status').hidden = true;
    $('history-family').textContent = inFamily ? 'Manage family' : 'Set up family sharing';
    const error = inFamily ? loaded.error : '';
    $('members-error').hidden = !error;
    $('members-error-text').textContent = error;
    const note = $('members-note');
    let said = '';
    if (!inFamily) {
      said =
        state === 'removed'
          ? 'This phone was removed from the family, so only the people named on its own passes are listed.'
          : 'This phone isn’t in a family. Link your family’s phones, and everyone is listed here with their phones.';
    } else if (phones === null && !error) said = 'Loading the family’s phones…';
    note.hidden = !said;
    note.textContent = said;

    // ----- what everyone did -----
    const names = people.map((m) => m.name).filter((name) => name !== '');
    if (filter !== null && !names.includes(filter)) filter = null;
    const bar = $('activity-filter');
    // Nothing to choose between with one person or none.
    bar.hidden = names.length < 2;
    bar.replaceChildren(filterButton('Everyone', null), ...names.map((name) => filterButton(name, name)));

    const lines = activityOf(activity(deps.passes(), phones), filter);
    $('activity-log').replaceChildren(...lines.slice(0, limit).map(activityItem));
    $('activity-card').hidden = lines.length === 0;
    $('activity-more').hidden = lines.length <= limit;
    const empty = $('activity-empty');
    empty.hidden = lines.length > 0;
    empty.textContent =
      filter === null ? 'Nothing yet. Rides and new passes are listed here, with who it was and when.' : `Nothing from ${filter} on the passes that are here now.`;
    $('activity-note').hidden = lines.length === 0;
  }

  $('activity-more').addEventListener('click', () => {
    const shown = $('activity-log').children.length;
    limit += HISTORY_PAGE;
    render();
    // The button may be gone now: the place to go on reading from is the first line it added.
    ($('activity-log').children[shown]?.querySelector('a') as HTMLElement | null)?.focus();
  });
  $('history-invite').addEventListener('click', () => deps.family()?.invite($('history-invite'), $('history-invite-status')));
  $('history-family').addEventListener('click', () => deps.family()?.open());
  $('members-retry').addEventListener('click', () => void deps.family()?.loadPhones());

  return {
    opened() {
      filter = null;
      limit = HISTORY_PAGE;
      $('history-invite-status').hidden = true;
      void deps.family()?.loadPhones();
    },
    render,
  };
}
