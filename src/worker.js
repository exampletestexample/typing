// Cloudflare Worker + Durable Object による対戦サーバー。
// ・常設の公開部屋(ひろば1〜3): 2人以上で自動的にラウンドが始まる(最大8人)
// ・1対1対戦(ランダム / ルームコード)
// ・ロビー/部屋のチャット
// スコア・判定・単語の管理はすべてサーバー側で行う(サーバー権威型)。
import { DurableObject } from "cloudflare:workers";
import T from "../public/typing.js";   // クライアントと同じ判定ロジックを共有

const GAME_MS = 45000;
const DUEL_COUNT_MS = 3000, ROOM_COUNT_MS = 10000, RESULT_MS = 10000;
const KEYS_PER_SEC = 20;                 // 打鍵の上限(秒間20打)
const REFILL_MS = 1000 / KEYS_PER_SEC;
const BURST = 3;                         // 通信の揺らぎで連続到着しても許容する最大数
const PUBLIC_ROOMS = [["r1", "ひろば1"], ["r2", "ひろば2"], ["r3", "ひろば3"]];
const ROOM_MAX = 8, LOG_MAX = 40;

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
// 制御文字・双方向制御文字・ゼロ幅文字を除去して空白を詰める
const clean = s => String(s || "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();
const newG = () => ({ idx: 0, st: null, score: 0, combo: 0, miss: 0, keys: 0, words: 0, tok: BURST, last: 0 });
const mkRoom = (id, name, pub, max) => ({ id, name, pub, max, ps: [], seq: [], state: "idle", endAt: 0, cdAt: 0, timer: null, cd: null, bt: null, resT: null, log: [] });
const names = r => r.ps.map(p => p.name);

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.members = new Set();   // 接続中の全員
    this.waiting = new Map();   // 1対1の待機者(キー: ルームコード or #random)
    this.rooms = new Map();
    this.log = [];              // ロビーのチャット履歴
    for (const [id, name] of PUBLIC_ROOMS) this.rooms.set(id, mkRoom(id, name, true, ROOM_MAX));
  }

  fetch() {
    const { 0: client, 1: ws } = new WebSocketPair();
    ws.accept();
    const p = { ws, name: "", zone: null, room: null, g: null, spec: false, dead: false,
      n: 0, t0: Date.now(), ch: { tok: 3, last: Date.now(), prev: "" } };
    this.members.add(p);
    ws.addEventListener("message", e => {
      const now = Date.now();                       // イベント洪水対策
      if (now - p.t0 > 1000) { p.t0 = now; p.n = 0; }
      if (++p.n > 80) { try { ws.close(1008, "rate"); } catch {} return; }
      if (typeof e.data !== "string" || e.data.length > 400) return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m && typeof m.t === "string") this.handle(p, m.t, m.d);
    });
    ws.addEventListener("close", () => this.drop(p));
    ws.addEventListener("error", () => this.drop(p));
    return new Response(null, { status: 101, webSocket: client });
  }

  /* ---------- 送信ヘルパー ---------- */
  send(p, t, d = {}) { try { p.ws.send(JSON.stringify({ t, d })); } catch {} }
  bcast(r, t, d) { r.ps.forEach(p => this.send(p, t, d)); }
  roomList() {
    return [...this.rooms.values()].filter(r => r.pub)
      .map(r => ({ id: r.id, name: r.name, n: r.ps.length, max: r.max, state: r.state }));
  }
  lobbyData() { return { rooms: this.roomList(), log: this.log }; }
  pushRooms() {
    const d = { rooms: this.roomList() };
    for (const p of this.members) if (p.zone === "lobby") this.send(p, "rooms", d);
  }
  post(r, m) { r.log.push(m); if (r.log.length > LOG_MAX) r.log.shift(); this.bcast(r, "chat", m); }

  /* ---------- メッセージ処理 ---------- */
  handle(p, t, d) {
    if (t === "hello") return this.hello(p, d);
    if (!p.name) return;
    switch (t) {
      case "enter": return this.enter(p, d);
      case "quick": return this.quick(p, d);
      case "leave": return this.leave(p, true);
      case "chat": return this.chat(p, d);
      case "key": return this.key(p, d);
    }
  }

  hello(p, d) {
    if (p.name) return;
    p.name = clean(d && d.name).slice(0, 12) || "名無し";
    p.zone = "lobby";
    this.send(p, "lobby", this.lobbyData());
  }

  chat(p, d) {
    const text = clean(d && d.text).slice(0, 100);
    if (!text) return;
    const c = p.ch, now = Date.now();
    c.tok = Math.min(3, c.tok + (now - c.last) / 1000); c.last = now;   // 約1発言/秒、最大3連続
    if (c.tok < 1) { this.send(p, "chat", { sys: 1, t: "発言が速すぎます" }); return; }
    if (text === c.prev) return;                                          // 同文連投は無視
    c.tok -= 1; c.prev = text;
    const m = { n: p.name, t: text };
    if (p.room) this.post(p.room, m);
    else if (p.zone === "lobby") {
      this.log.push(m); if (this.log.length > LOG_MAX) this.log.shift();
      for (const q of this.members) if (q.zone === "lobby") this.send(q, "chat", m);
    }
  }

  /* ---------- 入室 / 退室 ---------- */
  enter(p, d) {
    if (p.room || p.zone !== "lobby") return;
    for (const [k, v] of this.waiting) if (v === p) this.waiting.delete(k);
    const r = this.rooms.get(String((d && d.id) || ""));
    if (!r || !r.pub) return;
    if (r.ps.length >= r.max) { this.send(p, "chat", { sys: 1, t: "その部屋は満員です" }); return; }
    r.ps.push(p); p.room = r; p.zone = "room"; p.g = null; p.spec = false;
    this.send(p, "room", { id: r.id, name: r.name, pub: true, state: r.state, log: r.log, players: names(r) });
    if (r.state === "count") { p.g = newG(); this.send(p, "count", { ms: Math.max(0, r.cdAt - Date.now()) }); }
    else if (r.state === "play") { p.spec = true; this.send(p, "spec", { ms: Math.max(0, r.endAt - Date.now()) }); }
    this.bcast(r, "players", { list: names(r) });
    this.post(r, { sys: 1, t: `${p.name} が入室しました` });
    this.tryStart(r); this.pushRooms();
  }

  leave(p, notify) {
    const r = p.room;
    if (r) {
      p.room = null; p.zone = "lobby"; p.g = null; p.spec = false;
      r.ps = r.ps.filter(x => x !== p);
      if (r.pub) {
        this.bcast(r, "players", { list: names(r) });
        this.post(r, { sys: 1, t: `${p.name} が退室しました` });
        if (r.state === "count" && r.ps.length < 2) {            // 人が足りなくなったら開始を取り消す
          clearTimeout(r.cd); r.state = "idle"; r.ps.forEach(x => x.g = null);
          this.bcast(r, "rstate", { state: "idle" });
        } else if (r.state === "play" && !r.ps.some(x => x.g && !x.spec)) this.finish(r, "time");
      } else {
        if (r.state === "count" || r.state === "play") this.finish(r, "left");
        if (!r.ps.length) this.rooms.delete(r.id);
      }
      this.pushRooms();
    }
    if (notify && !p.dead) this.send(p, "lobby", this.lobbyData());
  }

  drop(p) {
    if (p.dead) return; p.dead = true;
    this.members.delete(p);
    for (const [k, v] of this.waiting) if (v === p) this.waiting.delete(k);
    this.leave(p, false);
  }

  /* ---------- 1対1 ---------- */
  quick(p, d) {
    if (p.zone !== "lobby" || p.room) return;
    for (const [k, v] of this.waiting) if (v === p) this.waiting.delete(k);
    const code = /^[A-Za-z0-9]{1,8}$/.test(d && d.code) ? d.code.toUpperCase() : "";
    const key = code || "#random", w = this.waiting.get(key);
    if (w && w !== p && !w.dead && w.zone === "lobby" && !w.room) { this.waiting.delete(key); this.duel(w, p); }
    else { this.waiting.set(key, p); this.send(p, "waiting", { code }); }
  }

  duel(a, b) {
    const r = mkRoom(crypto.randomUUID(), "1対1対戦", false, 2);
    this.rooms.set(r.id, r);
    [a, b].forEach(p => { r.ps.push(p); p.room = r; p.zone = "room"; p.spec = false; });
    r.ps.forEach(p => this.send(p, "room", { id: r.id, name: r.name, pub: false, state: "count", log: [], players: names(r) }));
    this.startCount(r, DUEL_COUNT_MS);
  }

  /* ---------- ラウンド進行 ---------- */
  tryStart(r) {
    if (r.state !== "idle") return;
    if (r.ps.length >= 2) this.startCount(r, ROOM_COUNT_MS);
    else this.bcast(r, "rstate", { state: "idle" });
  }

  startCount(r, ms) {
    r.state = "count"; r.cdAt = Date.now() + ms;
    r.ps.forEach(p => { p.g = newG(); p.spec = false; this.send(p, "count", { ms }); });
    r.cd = setTimeout(() => this.begin(r), ms);
    this.pushRooms();
  }

  begin(r) {
    if (r.state !== "count") return;
    if (r.pub && r.ps.length < 2) {
      r.state = "idle"; r.ps.forEach(p => p.g = null);
      this.bcast(r, "rstate", { state: "idle" }); this.pushRooms(); return;
    }
    r.state = "play"; r.seq = []; r.endAt = Date.now() + GAME_MS;
    r.ps.forEach(p => { p.g.last = Date.now(); this.send(p, "go", { ms: GAME_MS }); this.sendWord(r, p); });
    r.bt = setInterval(() => this.board(r), 400);
    r.timer = setTimeout(() => this.finish(r, "time"), GAME_MS);
    this.pushRooms();
  }

  sendWord(r, p) {
    const g = p.g;
    while (r.seq.length <= g.idx) {      // 全員に同じ順番で出題(公平性)。先の単語は渡さない
      let w; do { w = rnd(T.WORDS.length); } while (w === r.seq[r.seq.length - 1]);
      r.seq.push(w);
    }
    const w = T.WORDS[r.seq[g.idx]];
    g.st = T.makeState(w[1]);
    this.send(p, "word", { d: w[0], k: w[1] });
  }

  ranking(r) {
    const list = r.ps.filter(p => p.g && !p.spec).map(p => ({ p, n: p.name, s: p.g.score, w: p.g.words, m: p.g.miss, k: p.g.keys }))
      .sort((a, b) => b.s - a.s);
    list.forEach(x => x.r = 1 + list.filter(y => y.s > x.s).length);
    return list;
  }

  board(r) {
    if (r.state !== "play") return;
    const list = this.ranking(r);
    r.ps.forEach(q => this.send(q, "board", { list: list.map(x => ({ n: x.n, s: x.s, me: x.p === q })) }));
  }

  // クライアントが送るのは「押したキー1文字」だけ。判定とスコア計算はここで行う
  key(p, ch) {
    const r = p.room, g = p.g, now = Date.now();
    if (!r || r.state !== "play" || !g || p.spec || now > r.endAt) return;
    if (typeof ch !== "string" || !/^[a-z-]$/.test(ch)) return;
    g.tok = Math.min(BURST, g.tok + (now - g.last) / REFILL_MS); g.last = now;
    if (g.tok < 1) { this.send(p, "sync", { t: g.st.typed }); return; }   // 秒間20打超は無効
    g.tok -= 1;
    const res = T.feed(g.st, ch);
    if (res === "miss") { g.miss++; g.combo = 0; }
    else {
      g.keys++; g.combo++; g.score += 10 + Math.min(Math.floor(g.combo / 10), 10) * 2;
      if (res === "done") { g.score += g.st.tokens.length * 5; g.words++; g.idx++; this.sendWord(r, p); }
    }
    this.send(p, "me", { s: g.score });
  }

  finish(r, reason) {
    if (r.state !== "play" && r.state !== "count") return;
    clearTimeout(r.timer); clearTimeout(r.cd); clearInterval(r.bt);
    const list = this.ranking(r);
    r.ps.forEach(q => {
      const mine = list.find(x => x.p === q);
      this.send(q, "end", {
        reason, rank: mine ? mine.r : 0,
        list: list.map(x => ({ n: x.n, s: x.s, w: x.w, m: x.m, k: x.k, r: x.r, me: x.p === q })),
      });
    });
    if (!r.pub) {                                   // 1対1の部屋は終了後に解散
      r.state = "end";
      r.ps.forEach(q => { q.room = null; q.zone = "lobby"; q.g = null; q.spec = false; });
      this.rooms.delete(r.id);
    } else {                                        // 常設の部屋は結果発表のあと次のラウンドへ
      r.state = "result";
      r.resT = setTimeout(() => {
        if (r.state !== "result") return;
        r.state = "idle"; r.ps.forEach(q => { q.g = null; q.spec = false; });
        this.tryStart(r); this.pushRooms();
      }, RESULT_MS);
    }
    this.pushRooms();
  }
}
