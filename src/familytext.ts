// The words the family screens use for the engine's states. Pure functions, so they can be tested
// without a page.

import type { FamilyDevice, FamilyErrorCode, FamilyStatus } from './family/engine';
import { formatDay, relativeTime } from './format';

const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/** An engine message as a sentence: they come without a full stop. */
export const sentence = (message: string): string => (/[.!?]$/.test(message) ? message : `${message}.`);

export interface StatusView {
  /** Show that a sync is running: only one the person asked for, or one that is taking a while. */
  showSyncing: boolean;
  /** `navigator.onLine`. */
  online: boolean;
  now: number;
}

function waiting(s: FamilyStatus, online: boolean): string {
  const changes = `${s.pending} ${s.pending === 1 ? 'change' : 'changes'} waiting`;
  // Offline is the usual reason and needs no explaining. Anything else is worth saying.
  return s.error && online ? `${changes} · ${lowerFirst(s.error)}` : `${changes} — will send when online`;
}

/** Changes are waiting and aren't simply on their way: a sync that works clears them within a moment. */
const stuck = (s: FamilyStatus): boolean => s.pending > 0 && (!s.syncing || s.error !== null);

/** Whether the status deserves attention: something is waiting or the last sync failed. */
export function needsAttention(s: FamilyStatus, view: Pick<StatusView, 'showSyncing'>): boolean {
  return !(s.syncing && view.showSyncing) && (stuck(s) || s.error !== null);
}

/** The few words after “Family ·” on the list of passes. */
export function statusSummary(s: FamilyStatus, view: StatusView): string {
  if (s.syncing && view.showSyncing) return 'syncing…';
  if (stuck(s)) return waiting(s, view.online);
  if (s.error) return lowerFirst(s.error);
  return s.lastSyncAt === null && !s.syncing ? 'not synced yet' : 'up to date';
}

/** The status line in the Family dialog, with when the last sync went through. */
export function statusDetail(s: FamilyStatus, view: StatusView): string {
  if (s.syncing && view.showSyncing) return 'Syncing…';
  const last = s.lastSyncAt === null ? '' : relativeTime(s.lastSyncAt, view.now);
  const since = last ? ` · last synced ${last}` : '';
  if (stuck(s)) return `${waiting(s, view.online)}${since}`;
  if (s.error) return `${s.error}${since}`;
  return last ? `Up to date · synced ${last}` : s.syncing ? 'Up to date' : 'Not synced yet';
}

export const phoneName = (d: Pick<FamilyDevice, 'name'>): string => d.name || 'Unnamed phone';

/** How and when a phone came into the family. */
export function phoneJoined(d: FamilyDevice): string {
  const how = d.via === 'create' ? 'Set up family sharing' : d.via === 'recovery' ? 'Joined with the recovery code' : 'Joined with an invitation';
  return `${how} ${formatDay(d.createdAt)}`;
}

/** When the server last heard from a phone. */
export const phoneSeen = (d: FamilyDevice, now: number): string => `Last seen ${relativeTime(d.lastSeenAt, now)}`;

/** The question asked before removing a phone. */
export function removeQuestion(d: Pick<FamilyDevice, 'name'>): string {
  return d.name ? `Remove ${d.name}’s phone from the family?` : 'Remove this unnamed phone from the family?';
}

/** What the text being joined with was: an invitation link, a recovery link, or a bare code that could be either. */
export type JoinKind = 'join' | 'recover' | 'code';

/** Why joining didn't work, and what to do about it. */
export function joinFailure(code: FamilyErrorCode, message: string, kind: JoinKind): string {
  if (code === 'invalid_invite') {
    if (kind === 'join') return 'That invitation has expired or was already used. Ask for a new one.';
    if (kind === 'recover') return 'That recovery code no longer works. It was replaced or cancelled.';
    return 'That code no longer works. An invitation works once, for 24 hours; a recovery code stops working when it is replaced or cancelled.';
  }
  if (code === 'network') return 'Couldn’t reach the server. Check your connection and try again.';
  return sentence(message);
}

export interface Platform {
  userAgent: string;
  maxTouchPoints: number;
  /** Safari's own flag for a page opened from the home screen. */
  standalone?: boolean;
}

/**
 * An iPhone or iPad showing the app in a browser tab rather than from the home screen. There the
 * home-screen app keeps its own separate storage, so joining in the tab doesn't join the app.
 * iPadOS calls itself a Mac; the touch screen tells them apart.
 */
export function isIosBrowserTab(platform: Platform, standaloneDisplay: boolean): boolean {
  const ios = /iPhone|iPad|iPod/.test(platform.userAgent) || (/Macintosh/.test(platform.userAgent) && platform.maxTouchPoints > 1);
  return ios && !(platform.standalone === true || standaloneDisplay);
}
