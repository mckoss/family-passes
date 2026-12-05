import { describe, expect, it } from 'vitest';
import type { FamilyDevice, FamilyStatus } from './family/engine';
import {
  isIosBrowserTab,
  joinFailure,
  needsAttention,
  phoneJoined,
  phoneName,
  phoneSeen,
  removeQuestion,
  sentence,
  statusDetail,
  statusSummary,
} from './familytext';
import { formatDay } from './format';

const NOW = Date.UTC(2026, 11, 4, 20, 0, 0);
const MINUTE = 60_000;

const status = (over: Partial<FamilyStatus> = {}): FamilyStatus => ({
  state: 'active',
  syncing: false,
  lastSyncAt: NOW - 2 * MINUTE,
  pending: 0,
  error: null,
  ...over,
});
const view = (over: Partial<{ showSyncing: boolean; online: boolean }> = {}) => ({ showSyncing: false, online: true, now: NOW, ...over });

const device = (over: Partial<FamilyDevice> = {}): FamilyDevice => ({
  id: 'd1',
  name: 'Debbie',
  createdAt: NOW - 3 * 86_400_000,
  lastSeenAt: NOW - 5 * MINUTE,
  via: 'invite',
  current: false,
  ...over,
});

describe('the status line on the list of passes', () => {
  it('says “up to date” when nothing is waiting', () => {
    expect(statusSummary(status(), view())).toBe('up to date');
    expect(needsAttention(status(), view())).toBe(false);
  });

  it('doesn’t flicker for a quick sync in the background', () => {
    expect(statusSummary(status({ syncing: true }), view())).toBe('up to date');
    expect(statusSummary(status({ syncing: true, pending: 1 }), view())).toBe('up to date');
    expect(needsAttention(status({ syncing: true, pending: 1 }), view())).toBe(false);
  });

  it('says “syncing…” for a sync that was asked for or is taking a while', () => {
    expect(statusSummary(status({ syncing: true }), view({ showSyncing: true }))).toBe('syncing…');
    expect(statusSummary(status({ syncing: true, pending: 2, error: 'Couldn’t reach the server' }), view({ showSyncing: true }))).toBe('syncing…');
    expect(needsAttention(status({ syncing: true, pending: 2 }), view({ showSyncing: true }))).toBe(false);
  });

  it('counts the changes that are waiting', () => {
    expect(statusSummary(status({ pending: 1 }), view({ online: false }))).toBe('1 change waiting — will send when online');
    expect(statusSummary(status({ pending: 3, error: 'Couldn’t reach the server' }), view({ online: false }))).toBe(
      '3 changes waiting — will send when online',
    );
    expect(needsAttention(status({ pending: 1 }), view({ online: false }))).toBe(true);
  });

  it('gives the reason when changes wait although the phone is online', () => {
    expect(statusSummary(status({ pending: 2, error: 'The server is busy' }), view())).toBe('2 changes waiting · the server is busy');
  });

  it('says why the last sync failed', () => {
    expect(statusSummary(status({ error: 'Couldn’t reach the server' }), view())).toBe('couldn’t reach the server');
    expect(needsAttention(status({ error: 'Couldn’t reach the server' }), view())).toBe(true);
  });

  it('says so before the first sync', () => {
    expect(statusSummary(status({ lastSyncAt: null }), view())).toBe('not synced yet');
    expect(statusSummary(status({ lastSyncAt: null, syncing: true }), view())).toBe('up to date');
  });
});

describe('the status line in the Family dialog', () => {
  it('says when the last sync was', () => {
    expect(statusDetail(status(), view())).toBe('Up to date · synced 2 minutes ago');
    expect(statusDetail(status({ lastSyncAt: NOW }), view())).toBe('Up to date · synced just now');
    expect(statusDetail(status({ lastSyncAt: null }), view())).toBe('Not synced yet');
  });

  it('says “Syncing…” only when the list of passes would', () => {
    expect(statusDetail(status({ syncing: true }), view({ showSyncing: true }))).toBe('Syncing…');
    expect(statusDetail(status({ syncing: true }), view())).toBe('Up to date · synced 2 minutes ago');
  });

  it('keeps the time of the last sync beside what is wrong', () => {
    expect(statusDetail(status({ pending: 1 }), view({ online: false }))).toBe('1 change waiting — will send when online · last synced 2 minutes ago');
    expect(statusDetail(status({ error: 'Couldn’t reach the server' }), view())).toBe('Couldn’t reach the server · last synced 2 minutes ago');
    expect(statusDetail(status({ error: 'Couldn’t reach the server', lastSyncAt: null }), view())).toBe('Couldn’t reach the server');
  });
});

describe('linked phones', () => {
  it('names a phone after its person, or says it has no name yet', () => {
    expect(phoneName(device())).toBe('Debbie');
    expect(phoneName(device({ name: null }))).toBe('Unnamed phone');
    expect(phoneName(device({ name: '' }))).toBe('Unnamed phone');
  });

  it('says how and when a phone joined', () => {
    const day = formatDay(device().createdAt);
    expect(phoneJoined(device({ via: 'create' }))).toBe(`Set up family sharing ${day}`);
    expect(phoneJoined(device({ via: 'invite' }))).toBe(`Joined with an invitation ${day}`);
    expect(phoneJoined(device({ via: 'recovery' }))).toBe(`Joined with the recovery code ${day}`);
  });

  it('says when a phone was last seen', () => {
    expect(phoneSeen(device(), NOW)).toBe('Last seen 5 minutes ago');
    expect(phoneSeen(device({ lastSeenAt: NOW }), NOW)).toBe('Last seen just now');
  });

  it('asks before removing a phone, by name where it has one', () => {
    expect(removeQuestion(device())).toBe('Remove Debbie’s phone from the family?');
    expect(removeQuestion(device({ name: null }))).toBe('Remove this unnamed phone from the family?');
  });
});

describe('why joining failed', () => {
  it('tells an invitation from a recovery code', () => {
    expect(joinFailure('invalid_invite', 'x', 'join')).toBe('That invitation has expired or was already used. Ask for a new one.');
    expect(joinFailure('invalid_invite', 'x', 'recover')).toBe('That recovery code no longer works. It was replaced or cancelled.');
    expect(joinFailure('invalid_invite', 'x', 'code')).toContain('That code no longer works.');
  });

  it('says what to do when the server can’t be reached', () => {
    expect(joinFailure('network', 'Couldn’t reach the server', 'join')).toBe('Couldn’t reach the server. Check your connection and try again.');
  });

  it('passes anything else on as a sentence', () => {
    expect(joinFailure('rate_limited', 'Too many tries. Wait a minute and try again', 'join')).toBe('Too many tries. Wait a minute and try again.');
    expect(sentence('Already there.')).toBe('Already there.');
    expect(sentence('Really?')).toBe('Really?');
  });
});

describe('an iPhone showing the app in a browser tab', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
  const android = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

  it('is recognized in Safari, and not when opened from the home screen', () => {
    expect(isIosBrowserTab({ userAgent: iphone, maxTouchPoints: 5 }, false)).toBe(true);
    expect(isIosBrowserTab({ userAgent: iphone, maxTouchPoints: 5, standalone: false }, false)).toBe(true);
    expect(isIosBrowserTab({ userAgent: iphone, maxTouchPoints: 5, standalone: true }, false)).toBe(false);
    expect(isIosBrowserTab({ userAgent: iphone, maxTouchPoints: 5 }, true)).toBe(false);
  });

  it('includes an iPad, which calls itself a Mac, but not a real Mac', () => {
    expect(isIosBrowserTab({ userAgent: mac, maxTouchPoints: 5 }, false)).toBe(true);
    expect(isIosBrowserTab({ userAgent: mac, maxTouchPoints: 0 }, false)).toBe(false);
  });

  it('is not an Android phone', () => {
    expect(isIosBrowserTab({ userAgent: android, maxTouchPoints: 5 }, false)).toBe(false);
  });
});
