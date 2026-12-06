// A tab owns its resume capability. It is never part of room cards or invitations.
export const RESUME_MS = 60_000;
const KEY = 'tanki2011.room.resume.v1';
const OPTIONS_KEY = 'tanki2011.room.connection.v1';
export const validToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function resumeToken() {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}
export function tabStorage() { try { return globalThis.sessionStorage; } catch { return null; } }
export class ResumeStore {
  constructor(storage = tabStorage()) { this.storage = storage; }
  options() {
    try {
      const value = JSON.parse(this.storage?.getItem(OPTIONS_KEY) || '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }
  saveOptions(value) { try { this.storage?.setItem(OPTIONS_KEY, JSON.stringify(value)); } catch { /* Tab storage may be disabled. */ } }
  read(code) {
    try {
      const value = JSON.parse(this.storage?.getItem(KEY) || 'null');
      return value && (!code || value.code === code) && validToken(value.token) &&
        typeof value.hostId === 'string' && typeof value.playerId === 'string' ? value : null;
    } catch { return null; }
  }
  write(value) { try { this.storage?.setItem(KEY, JSON.stringify(value)); } catch { /* Storage may be disabled. */ } }
  clear() { try { this.storage?.removeItem(KEY); } catch { /* Storage may be disabled. */ } }
}
