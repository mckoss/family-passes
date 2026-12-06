// What the History page lists: who is in the family, and what each person did. Pure functions, so
// they can be tested without a page. Everything here is read from the passes on this phone and
// from the family's list of phones; nothing is kept for it.

import type { FamilyDevice } from './family/engine';
import { countText, history, rides, type Pass, type PassKind, type RideEvent, type Step } from './passes';

/** What an event did, in words that follow the person's name: "used 1 ride". */
export function stepText({ event: e, before }: Step, kind: PassKind): string {
  let text: string;
  if (e.type === 'use') text = kind === 'other' ? `recorded ${countText(kind, e.n)}` : `used ${rides(e.n)}`;
  else if (!e.by) text = `Earlier history not transferred: ${countText(kind, e.n)} left`;
  else text = e.undone || before === e.n ? `set the count to ${e.n}` : `set the count to ${e.n} (was ${before})`;
  return e.undone ? `${text} · undone` : text;
}

/** The name an event is listed under. A count carried over from elsewhere has nobody's. */
export const stepWho = (e: RideEvent): string => e.by || (e.type === 'use' ? 'Someone' : '');

/** One line of the family's history. */
export interface Activity {
  at: number;
  /** Who did it. Empty when that isn't known. */
  by: string;
  /** The name shown in front of `text`, if any: `by`, or "Someone". */
  who: string;
  /** What happened, in words that follow the name. */
  text: string;
  /** The pass it happened to. Null for a phone joining the family. */
  pass: { id: string; name: string } | null;
  undone: boolean;
}

/** How a phone came into the family, in words that follow the person's name. */
export function joinedText(d: Pick<FamilyDevice, 'via'>): string {
  if (d.via === 'create') return 'set up family sharing';
  return d.via === 'recovery' ? 'joined with the recovery code' : 'joined with an invitation';
}

/**
 * Everything that has happened, newest first: the rides and corrections on each pass, each pass
 * being added, and (when the family's phones are known) each phone joining. A deleted pass takes
 * its history with it, so nothing of it is here.
 */
export function activity(passes: Pass[], phones: FamilyDevice[] | null = null): Activity[] {
  // Each line with the moment it is ordered by.
  const out: { a: Activity; key: number }[] = [];
  for (const p of passes) {
    const pass = { id: p.id, name: p.name };
    for (const step of history(p)) {
      const e = step.event;
      const a: Activity = { at: e.at, by: e.by, who: stepWho(e), text: stepText(step, p.kind), pass, undone: e.undone === true };
      // A ride's time is kept in whole seconds, rounded down, and everything else to the
      // millisecond. Ordered by the end of its second, a ride is never listed as older than the
      // adding of its own pass, or than its phone joining, a moment before it.
      out.push({ a, key: e.at + 999 });
    }
    // Passes from before this was recorded have no date.
    if (p.createdAt > 0) {
      const by = p.addedBy ?? '';
      out.push({ a: { at: p.createdAt, by, who: by, text: by ? 'added the pass' : 'Pass added', pass, undone: false }, key: p.createdAt });
    }
  }
  for (const d of phones ?? []) {
    const by = d.name ?? '';
    out.push({ a: { at: d.createdAt, by, who: by, text: by ? joinedText(d) : `A phone ${joinedText(d)}`, pass: null, undone: false }, key: d.createdAt });
  }
  // Newest first. Things at the same moment keep the order they were found in.
  return out.map((x, i) => ({ ...x, i })).sort((x, y) => y.key - x.key || x.i - y.i).map(({ a }) => a);
}

/** A person in the family, or one who is named in the passes' history. */
export interface Member {
  /** Empty for the phones nobody has put a name to yet. */
  name: string;
  /** The person using this phone. */
  you: boolean;
  /** Their phones in the family, oldest first. Empty when not in a family, or before the list is loaded. */
  phones: FamilyDevice[];
  /** Ferry rides they used, not counting undone ones. */
  rides: number;
  /** Uses they recorded on other passes, not counting undone ones. */
  uses: number;
}

export interface MemberSources {
  passes: Pass[];
  /** The family's phones, or null when they aren't known (not in a family, offline, still loading). */
  phones: FamilyDevice[] | null;
  /** Names this phone has heard from the family's phones, known without asking the server. */
  known: string[];
  /** The name of the person using this phone. Empty until they have given it. */
  user: string;
}

/**
 * The people to list: whoever has a phone in the family, and whoever is named in the history of
 * the passes. The person using this phone comes first, then the others by name; phones without a
 * name come last, together.
 */
export function members({ passes, phones, known, user }: MemberSources): Member[] {
  const byName = new Map<string, Member>();
  const member = (name: string): Member => {
    let m = byName.get(name);
    if (!m) {
      m = { name, you: name !== '' && name === user, phones: [], rides: 0, uses: 0 };
      byName.set(name, m);
    }
    return m;
  };
  if (user) member(user);
  for (const name of known) if (name) member(name);
  for (const d of phones ?? []) member(d.name ?? '').phones.push(d);
  for (const p of passes) {
    if (p.addedBy) member(p.addedBy);
    for (const e of p.events) {
      if (!e.by) continue;
      const m = member(e.by);
      if (e.type !== 'use' || e.undone) continue;
      if (p.kind === 'other') m.uses += e.n;
      else m.rides += e.n;
    }
  }
  const rank = (m: Member): number => (m.you ? 0 : m.name ? 1 : 2);
  return [...byName.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** What a person has used, in a few words: "14 rides used · 3 uses recorded". */
export function memberSummary(m: Pick<Member, 'rides' | 'uses'>): string {
  const parts = [...(m.rides ? [`${rides(m.rides)} used`] : []), ...(m.uses ? [`${countText('other', m.uses)} recorded`] : [])];
  return parts.join(' · ') || 'No rides recorded yet';
}

/** The lines to show for one person, or for everyone when `name` is null. */
export function activityOf(all: Activity[], name: string | null): Activity[] {
  return name === null ? all : all.filter((a) => a.by === name);
}
