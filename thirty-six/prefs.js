// Per-browser preferences and identity. Storage can be unavailable (private
// modes, embedded views) or cleared at any time, so every access is guarded
// and in-memory values carry on working for the session.

const KEY = 'thirty-six:prefs:v1';
const THEMES = ['stationery', 'tabletop', 'stargazing'];

const memory = load();

function load() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
  } catch {
    stored = {};
  }
  return {
    token: typeof stored.token === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(stored.token) ? stored.token : newToken(),
    name: typeof stored.name === 'string' ? stored.name : '',
    color: typeof stored.color === 'string' ? stored.color : '',
    theme: THEMES.includes(stored.theme) ? stored.theme : 'stationery',
    muted: stored.muted === true,
    // Sticker hint: never again once you've used a sticker; otherwise once per room.
    stickerUsed: stored.stickerUsed === true,
    nudgedRoom: typeof stored.nudgedRoom === 'string' ? stored.nudgedRoom : '',
  };
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    /* storage unavailable — keep working from memory */
  }
}

export const prefs = {
  get token() { return memory.token; },
  get name() { return memory.name; },
  get color() { return memory.color; },
  get theme() { return memory.theme; },
  get muted() { return memory.muted; },
  get stickerUsed() { return memory.stickerUsed; },
  get nudgedRoom() { return memory.nudgedRoom; },
  set(values) {
    Object.assign(memory, values);
    persist();
  },
};

persist(); // make sure a fresh token survives a refresh

export { THEMES };
