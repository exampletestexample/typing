// Cloudflare Worker + Durable Object による対戦サーバー。
// スコア・判定・単語の管理はすべてサーバー側で行う(サーバー権威型)。
import { DurableObject } from "cloudflare:workers";
import T from "../public/typing.js";   // クライアントと同じ判定ロジックを共有

const GAME_MS = 45000, COUNT_MS = 3000;
const KEYS_PER_SEC = 20;                 // 打鍵の上限(秒間20打)
const REFILL_MS = 1000 / KEYS_PER_SEC;   // 50msに1打ぶん回復
const BURST = 3;                         // 通信の揺らぎで連続到着しても許容する最大数

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname !== "/ws") return new Response("Not found", { status: 404 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const origin = req.headers.get("Origin");
    if (origin && new URL(origin).host !== u.host) return new Response("Forbidden", { status: 403 });
    return env.LOBBY.get(env.LOBBY.idFromName("main")).fetch(req);
  },
};

const rnd = n => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.waiting = new Map();   // 待機中のプレイヤー(キー: ルームコード or #random)
    this.rooms = new Map();
  }

  fetch() {
    const { 0: client, 1: ws } = new WebSocketPair();
    ws.accept();
    const p = { ws, name: "名無し", room: null, g: null, dead: false, n: 0, t0: Date.now() };
    ws.addEventListener("message", e => {
      // イベント洪水対策
      const now = Date.now();
      if (now - p.t0 > 1000) { p.t0 = now; p.n = 0; }
      if (++p.n > 80) { try { ws.close(1008, "rate"); } catch {} return; }
      if (typeof e.data !== "string" || e.data.length > 200) return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m && typeof m.t === "string") this.handle(p, m.t, m.d);
    });
    ws.addEventListener("close", () => this.drop(p));
    ws.addEventListener("error", () => this.drop(p));
    return new Response(null, { status: 101, webSocket: client });
  }

  send(p, t, d = {}) { try { p.ws.send(JSON.stringify({ t, d })); } catch {} }

  handle(p, t, d) {
    if (t === "join") return this.join(p, d);
    if (t === "key") return this.key(p, d);
  }

  join(p, d) {
    if (p.room || !d || typeof d !== "object") return;
    for (const [k, v] of this.waiting) if (v === p) this.waiting.delete(k);
    p.name = String(d.name || "名無し").replace(/[\r\n]/g, "").slice(0, 12) || "名無し";
    const code = /^[A-Za-z0-9]{1,8}$/.test(d.code) ? d.code.toUpperCase() : "";
    const key = code || "#random", w = this.waiting.get(key);
    if (w && w !== p && !w.dead) { this.waiting.delete(key); this.start(w, p); }
    else { this.waiting.set(key, p); this.send(p, "waiting", { code }); }
  }

  start(a, b) {
    const room = { id: crypto.randomUUID(), ps: [a, b], seq: [], state: "count", endAt: 0, timer: null };
    this.rooms.set(room.id, room);
    room.ps.forEach((p, i) => {
      p.room = room;
      p.g = { idx: 0, st: null, score: 0, combo: 0, miss: 0, keys: 0, words: 0, tok: BURST, last: 0 };
      this.send(p, "match", { opp: room.ps[1 - i].name });
      this.send(p, "count", { ms: COUNT_MS });
    });
    setTimeout(() => {
      if (room.state !== "count") return;
      room.state = "play"; room.endAt = Date.now() + GAME_MS;
      room.ps.forEach(p => { p.g.last = Date.now(); this.send(p, "go", { ms: GAME_MS }); this.sendWord(room, p); });
      room.timer = setTimeout(() => this.finish(room, "time"), GAME_MS);
    }, COUNT_MS);
  }

  sendWord(room, p) {
    const g = p.g;
    while (room.seq.length <= g.idx) {   // 両者に同じ順番で出題(公平性)。先の単語は渡さない
      let w; do { w = rnd(T.WORDS.length); } while (w === room.seq[room.seq.length - 1]);
      room.seq.push(w);
    }
    const w = T.WORDS[room.seq[g.idx]];
    g.st = T.makeState(w[1]);
    this.send(p, "word", { d: w[0], k: w[1] });
  }

  // クライアントが送るのは「押したキー1文字」だけ。判定とスコア計算はここで行う
  key(p, ch) {
    const room = p.room, g = p.g, now = Date.now();
    if (!room || room.state !== "play" || now > room.endAt) return;
    if (typeof ch !== "string" || !/^[a-z-]$/.test(ch)) return;
    g.tok = Math.min(BURST, g.tok + (now - g.last) / REFILL_MS); g.last = now;
    if (g.tok < 1) { this.send(p, "sync", { t: g.st.typed }); return; }   // 秒間20打超は無効
    g.tok -= 1;
    const r = T.feed(g.st, ch);
    if (r === "miss") { g.miss++; g.combo = 0; }
    else {
      g.keys++; g.combo++; g.score += 10 + Math.min(Math.floor(g.combo / 10), 10) * 2;
      if (r === "done") { g.score += g.st.tokens.length * 5; g.words++; g.idx++; this.sendWord(room, p); }
    }
    this.send(p, "me", { s: g.score });
    const o = room.ps.find(x => x !== p);
    if (o) this.send(o, "opp", { s: g.score, w: g.words });
  }

  finish(room, reason, leaver) {
    if (room.state === "end") return;
    room.state = "end"; clearTimeout(room.timer);
    const st = p => ({ s: p.g.score, w: p.g.words, m: p.g.miss, k: p.g.keys });
    room.ps.forEach((p, i) => {
      const o = room.ps[1 - i], a = p.g.score, b = o.g.score;
      const result = reason === "left" ? (p === leaver ? "lose" : "win") : a > b ? "win" : a < b ? "lose" : "draw";
      this.send(p, "end", { me: st(p), opp: st(o), result, reason });
      p.room = null;
    });
    this.rooms.delete(room.id);
  }

  drop(p) {
    if (p.dead) return; p.dead = true;
    for (const [k, v] of this.waiting) if (v === p) this.waiting.delete(k);
    if (p.room) this.finish(p.room, "left", p);
  }
}
