// Who is signed in on this phone and which group is active.
import { request } from './api.js';

const KEY = 'padel-account-v1';

function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (v && typeof v.token === 'string' && v.user) return { groups: [], groupId: null, ...v };
  } catch { /* fall through */ }
  return null;
}

export const account = {
  data: read(),
  get signedIn() { return !!this.data; },
  get token() { return this.data?.token ?? null; },
  get user() { return this.data?.user ?? null; },
  get groups() { return this.data?.groups ?? []; },
  get group() { return this.groups.find((g) => g.id === this.data?.groupId) || null; },
  // Shared mode: signed in and a group chosen.
  get active() { return !!this.group; },
  save() {
    try {
      if (this.data) localStorage.setItem(KEY, JSON.stringify(this.data));
      else localStorage.removeItem(KEY);
    } catch { /* this visit only */ }
  },
  set(token, user, groups) {
    const keep = this.data?.groupId;
    this.data = { token, user, groups, groupId: groups.some((g) => g.id === keep) ? keep : groups[0]?.id ?? null };
    this.save();
  },
  setGroups(groups) {
    if (!this.data) return;
    this.data.groups = groups;
    if (!groups.some((g) => g.id === this.data.groupId)) this.data.groupId = groups[0]?.id ?? null;
    this.save();
  },
  choose(groupId) { if (this.data) { this.data.groupId = groupId; this.save(); } },
  clear() { this.data = null; this.save(); },
  call(method, path, body) { return request(method, path, { body, token: this.token }); },
};
