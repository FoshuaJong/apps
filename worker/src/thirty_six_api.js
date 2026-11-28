// ─── Thirty-Six — Worker routes + room Durable Object ─────────────────────────
//
// Routes:
//   GET  /36, /36/                   → 302 to /thirty-six/
//   GET  /thirty-six/r/:CODE         → the app page (thirty-six/index.html)
//   POST /thirty-six/api/new         → create a room, returns { code }
//   WS   /thirty-six/api/room/:CODE  → join a room (proxied to ThirtySixRoom)
//
// The Durable Object is the only thing that changes room state. It runs every
// action through the shared rules module (thirty-six/rules.js), stores the
// result, and broadcasts the public view to every socket. Cursor, hover and
// tap messages are relayed between players without touching storage.
//
// Rooms delete themselves after 30 days without activity (DO alarm).

import { DurableObject } from 'cloudflare:workers';
import { addSeat, applyAction, createRoom, publicView, RuleError } from '../../thirty-six/rules.js';

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWX'; // no 0/O, 1/I, Y/Z
const CODE_LENGTH = 6;
const CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWX]{6}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
const ANCHOR_RE = /^[a-z0-9-]{1,32}$/;
const ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_MESSAGE_BYTES = 4096;
const MAX_CURSOR_POINTS = 8;
const ALARM_REFRESH_MS = 60 * 60 * 1000; // push the expiry back at most once an hour
const CREATE_ATTEMPTS = 5;

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function generateCode() {
  // Rejection sampling keeps every letter equally likely (256 isn't a multiple of 30).
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let code = '';
  while (code.length < CODE_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    for (const b of bytes) {
      if (b < limit && code.length < CODE_LENGTH) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    }
  }
  return code;
}

// ─── Request router ───────────────────────────────────────────────────────────

/** True for every path this module owns (checked by worker/src/index.js). */
export function isThirtySixPath(pathname) {
  return pathname === '/36' || pathname === '/36/'
    || pathname.startsWith('/thirty-six/api/')
    || pathname.startsWith('/thirty-six/r/');
}

export async function handleThirtySixRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/36' || path === '/36/') {
    return Response.redirect(new URL('/thirty-six/', url).toString(), 302);
  }

  // Room links are pretty URLs for the single app page; the page reads the code.
  if (path.startsWith('/thirty-six/r/')) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    return env.ASSETS.fetch(new Request(new URL('/thirty-six/', url), request));
  }

  if (path === '/thirty-six/api/new') {
    if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
    return createRoomRequest(request, env);
  }

  const roomMatch = path.match(/^\/thirty-six\/api\/room\/([^/]+)$/);
  if (roomMatch) {
    const code = roomMatch[1].toUpperCase();
    if (!CODE_RE.test(code)) return json({ error: 'BAD_CODE' }, 400);
    if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'EXPECTED_WEBSOCKET' }, 426);
    return env.THIRTY_SIX.get(env.THIRTY_SIX.idFromName(code)).fetch(request);
  }

  return json({ error: 'NOT_FOUND' }, 404);
}

async function createRoomRequest(request, env) {
  if (env.LIMITER) {
    // Fail open: a limiter outage or misconfiguration shouldn't stop people starting a room.
    try {
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await env.LIMITER.limit({ key: `thirty-six:new:${ip}` });
      if (!success) return json({ error: 'RATE_LIMITED' }, 429);
    } catch (err) {
      console.error('thirty-six: rate limiter unavailable', err);
    }
  }

  let body = {};
  try {
    const text = await request.text();
    if (text.length > 1024) return json({ error: 'BAD_REQUEST' }, 400);
    body = text ? JSON.parse(text) : {};
  } catch {
    return json({ error: 'BAD_REQUEST' }, 400);
  }
  const finale = body && body.finale === true;

  for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
    const code = generateCode();
    const stub = env.THIRTY_SIX.get(env.THIRTY_SIX.idFromName(code));
    const res = await stub.fetch('https://room/init', {
      method: 'POST',
      body: JSON.stringify({ code, finale }),
    });
    if (res.status === 201) return json({ code }, 201);
    if (res.status !== 409) return json({ error: 'CREATE_FAILED' }, 500);
  }
  return json({ error: 'CREATE_FAILED' }, 503);
}

// ─── Durable Object ───────────────────────────────────────────────────────────

export class ThirtySixRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = undefined; // undefined = not loaded yet, null = no room here
    this.auth = undefined; // { tokens: [token for seat 0, token for seat 1] }
    // Keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    await this.load();
    const url = new URL(request.url);

    if (url.pathname === '/init' && request.method === 'POST') {
      if (this.room) return new Response('exists', { status: 409 });
      const { code, finale } = await request.json();
      this.room = createRoom({ code, now: Date.now(), finale });
      this.auth = { tokens: [] };
      await this.save({ auth: true });
      return new Response('created', { status: 201 });
    }

    if (request.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ seat: null });
      if (!this.room) {
        server.send(JSON.stringify({ t: 'err', code: 'NOT_FOUND' }));
        server.close(4404, 'Room not found');
      } else {
        this.sendState(server);
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not found', { status: 404 });
  }

  // ── Hibernatable WebSocket handlers ─────────────────────────────────────────

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_BYTES) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    await this.load();
    if (!this.room) {
      this.send(ws, { t: 'err', code: 'NOT_FOUND' });
      return;
    }

    const att = ws.deserializeAttachment() || { seat: null };
    try {
      switch (msg.t) {
        case 'hello': return this.onHello(ws, msg);
        case 'join': return await this.onJoin(ws, msg);
        case 'claim': return await this.onClaim(ws, msg);
        case 'act': return await this.onAct(ws, att, msg);
        // While rock-paper-scissors picks are open, a cursor over a hand (or a
        // tap on one) would give the pick away, so presence isn't relayed.
        case 'cur':
          if (this.room.phase === 'rps') return;
          return this.relayCursor(ws, att, msg);
        case 'hover': return this.relay(ws, att, { t: 'hover', on: msg.on === true });
        case 'tap':
          if (this.room.phase === 'rps') return;
          if (typeof msg.anchor === 'string' && ANCHOR_RE.test(msg.anchor)) this.relay(ws, att, { t: 'tap', anchor: msg.anchor });
          return;
        default:
          return;
      }
    } catch (err) {
      if (err instanceof RuleError) {
        this.send(ws, { t: 'err', code: err.code, rid: msg.rid });
      } else {
        console.error('thirty-six: unexpected error', err && err.stack ? err.stack : err);
        this.send(ws, { t: 'err', code: 'INTERNAL', rid: msg.rid });
      }
    }
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(1000, 'Closing'); } catch { /* already closed */ }
    await this.afterDisconnect(ws);
  }

  async webSocketError(ws) {
    await this.afterDisconnect(ws);
  }

  async alarm() {
    await this.load();
    if (this.room && Date.now() - this.room.updatedAt < ROOM_TTL_MS) {
      await this.ctx.storage.setAlarm(this.room.updatedAt + ROOM_TTL_MS);
      return;
    }
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.close(4410, 'Room expired'); } catch { /* ignore */ }
    }
    await this.ctx.storage.deleteAll();
    this.room = null;
    this.auth = { tokens: [] };
  }

  // ── Message handlers ────────────────────────────────────────────────────────

  onHello(ws, { token }) {
    if (!TOKEN_RE.test(String(token))) return this.send(ws, { t: 'err', code: 'BAD_TOKEN' });
    const seat = this.auth.tokens.indexOf(token);
    if (seat >= 0) {
      ws.serializeAttachment({ seat });
      this.broadcast(); // presence changed
    } else {
      this.sendState(ws);
    }
  }

  async onJoin(ws, { token, name, color }) {
    if (!TOKEN_RE.test(String(token))) return this.send(ws, { t: 'err', code: 'BAD_TOKEN' });
    const existing = this.auth.tokens.indexOf(token);
    if (existing >= 0) return this.onHello(ws, { token });
    const { state, seat } = addSeat(this.room, { name, color }, Date.now());
    this.room = state;
    this.auth.tokens[seat] = token;
    ws.serializeAttachment({ seat });
    await this.save({ auth: true });
    this.broadcast();
  }

  /** Take over a seat whose player is offline (switched device, cleared storage). */
  async onClaim(ws, { token, seat }) {
    if (!TOKEN_RE.test(String(token))) return this.send(ws, { t: 'err', code: 'BAD_TOKEN' });
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.room.seats.length) {
      return this.send(ws, { t: 'err', code: 'BAD_SEAT' });
    }
    if (this.auth.tokens.includes(token)) return this.send(ws, { t: 'err', code: 'ALREADY_SEATED' });
    if (this.onlineSeats()[seat]) return this.send(ws, { t: 'err', code: 'SEAT_ONLINE' });
    this.auth.tokens[seat] = token;
    ws.serializeAttachment({ seat });
    await this.save({ auth: true });
    this.broadcast();
  }

  async onAct(ws, att, { a, rid }) {
    if (!Number.isInteger(att.seat)) return this.send(ws, { t: 'err', code: 'NOT_SEATED', rid });
    this.room = applyAction(this.room, att.seat, a, Date.now());
    await this.save();
    this.broadcast();
  }

  /**
   * Cursor paths arrive as { p: [[x, y, ms], …] }: a few points sampled since
   * the last message (x, y as 0–1 fractions of the board, ms from the first).
   * Older clients send a single { x, y }.
   */
  relayCursor(ws, att, { x, y, p, off }) {
    if (off === true) return this.relay(ws, att, { t: 'cur', off: true });
    const pos = (v) => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000;
    let points = Array.isArray(p) ? p : [[x, y, 0]];
    points = points.slice(0, MAX_CURSOR_POINTS).filter((pt) => Array.isArray(pt)
      && Number.isFinite(pt[0]) && Number.isFinite(pt[1]) && Number.isFinite(pt[2] ?? 0));
    if (!points.length) return;
    const clean = points.map(([px, py, ms = 0]) => [pos(px), pos(py), Math.round(Math.min(1000, Math.max(0, ms)))]);
    this.relay(ws, att, { t: 'cur', p: clean });
  }

  /** Send a presence-only message to everyone except the sender's seat. */
  relay(ws, att, payload) {
    if (!Number.isInteger(att.seat)) return;
    const text = JSON.stringify({ ...payload, s: att.seat });
    for (const other of this.ctx.getWebSockets()) {
      if (other === ws) continue;
      const otherAtt = other.deserializeAttachment();
      if (!otherAtt || otherAtt.seat === att.seat) continue;
      try { other.send(text); } catch { /* closing */ }
    }
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  async load() {
    if (this.room !== undefined) return;
    const stored = await this.ctx.storage.get(['room', 'auth']);
    this.room = stored.get('room') || null;
    this.auth = stored.get('auth') || { tokens: [] };
  }

  /**
   * Persist the room. Every action writes one row (the room). The tokens only
   * change on join/claim, and the expiry alarm only needs pushing back now and
   * then (alarm() re-checks updatedAt), which keeps storage writes per game low.
   */
  async save({ auth = false } = {}) {
    await this.ctx.storage.put(auth ? { room: this.room, auth: this.auth } : { room: this.room });
    const now = Date.now();
    if (!this.alarmPushedAt || now - this.alarmPushedAt > ALARM_REFRESH_MS) {
      await this.ctx.storage.setAlarm(now + ROOM_TTL_MS);
      this.alarmPushedAt = now;
    }
  }

  onlineSeats(exclude = null) {
    const online = this.room ? this.room.seats.map(() => false) : [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const att = ws.deserializeAttachment();
      if (att && Number.isInteger(att.seat) && att.seat < online.length) online[att.seat] = true;
    }
    return online;
  }

  async afterDisconnect(ws) {
    await this.load();
    if (this.room) this.broadcast(ws);
  }

  sendState(ws, view = publicView(this.room), online = this.onlineSeats()) {
    const att = ws.deserializeAttachment();
    this.send(ws, {
      t: 'state',
      view,
      online,
      you: att && Number.isInteger(att.seat) ? att.seat : null,
      serverNow: Date.now(),
    });
  }

  broadcast(exclude = null) {
    const view = publicView(this.room);
    const online = this.onlineSeats(exclude);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      this.sendState(ws, view, online);
    }
  }

  send(ws, payload) {
    try { ws.send(JSON.stringify(payload)); } catch { /* socket closing */ }
  }
}
