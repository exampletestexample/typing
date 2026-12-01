// クライアントとサーバーで共有するローマ字判定ロジック
(function (r, f) { typeof module === 'object' ? module.exports = f() : r.Typing = f(); })(this, function () {
  const B = {}, Y = {}, V = { 'ゃ': 'a', 'ゅ': 'u', 'ょ': 'o' };
  ('あa いi うu,wu,whu えe おo かka,ca きki くku,cu,qu けke,ce こko,co さsa しsi,shi,ci すsu せse,ce そso たta ちti,chi つtu,tsu てte とto なna にni ぬnu ねne のno はha ひhi ふhu,fu へhe ほho まma みmi むmu めme もmo やya ゆyu よyo らra りri るru れre ろro わwa をwo がga ぎgi ぐgu げge ごgo ざza じzi,ji ずzu ぜze ぞzo だda ぢdi づdu でde どdo ばba びbi ぶbu べbe ぼbo ぱpa ぴpi ぷpu ぺpe ぽpo ー-')
    .split(' ').forEach(e => B[e[0]] = e.slice(1).split(','));
  'きky しsy,sh ちty,ch,cy じzy,j,jy ぢdy にny ひhy みmy りry ぎgy びby ぴpy'
    .split(' ').forEach(e => Y[e[0]] = e.slice(1).split(','));

  const WORDS = [
    ['桜', 'さくら'], ['寿司', 'すし'], ['新幹線', 'しんかんせん'], ['コーヒー', 'こーひー'],
    ['富士山', 'ふじさん'], ['お好み焼き', 'おこのみやき'], ['切手', 'きって'], ['学校', 'がっこう'],
    ['自動販売機', 'じどうはんばいき'], ['東京', 'とうきょう'], ['旅行', 'りょこう'], ['ラーメン', 'らーめん'],
    ['一期一会', 'いちごいちえ'], ['天気予報', 'てんきよほう'], ['図書館', 'としょかん'], ['ありがとう', 'ありがとう'],
    ['お疲れ様', 'おつかれさま'], ['打ち上げ花火', 'うちあげはなび'], ['電子レンジ', 'でんしれんじ'],
    ['百人一首', 'ひゃくにんいっしゅ'], ['温泉旅館', 'おんせんりょかん'], ['ゲーム', 'げーむ'],
    ['岡山', 'おかやま'], ['桃太郎', 'ももたろう'], ['後楽園', 'こうらくえん'], ['夕焼け', 'ゆうやけ'],
    ['入道雲', 'にゅうどうぐも'], ['抹茶', 'まっちゃ'], ['手紙', 'てがみ'], ['夏祭り', 'なつまつり'],
    ['読書', 'どくしょ'], ['冒険', 'ぼうけん'], ['宇宙飛行士', 'うちゅうひこうし'], ['特急列車', 'とっきゅうれっしゃ']
  ];

  // 小書き文字は l / x 前置でも単独入力できる
  const SM = { 'ぁ': ['la', 'xa'], 'ぃ': ['li', 'xi'], 'ぅ': ['lu', 'xu'], 'ぇ': ['le', 'xe'], 'ぉ': ['lo', 'xo'],
    'ゃ': ['lya', 'xya'], 'ゅ': ['lyu', 'xyu'], 'ょ': ['lyo', 'xyo'] };
  const LTU = ['ltu', 'xtu', 'ltsu', 'xtsu'];

  // かな → 入力候補トークン列(各トークンは「受け付ける綴りの一覧」)
  function makeState(k) {
    const t = [], n = []; let s = false;
    for (let i = 0; i < k.length; i++) {
      const c = k[i];
      if (c === 'っ') { s = true; continue; }
      let o, isN = false;
      if (c === 'ん') { o = ['nn', 'xn']; isN = true; }
      else {
        o = B[c].slice();
        const sm = k[i + 1];
        if (SM[sm]) {                                   // ゃゅょぁぃぅぇぉ を直後に持つ場合
          i++;
          const y = Y[c] && V[sm] ? Y[c].map(x => x + V[sm]) : [];   // kya, cha, sha ...
          o = y.concat(o.flatMap(b => SM[sm].map(x => b + x)));      // chilyu, kixya ...
        }
      }
      if (s) { o = o.map(x => x[0] + x).concat(LTU.flatMap(p => o.map(x => p + x))); s = false; }  // kka / xtuka
      t.push(o); n.push(isN);
    }
    if (s) { t.push(LTU.slice()); n.push(false); }
    // 「ん」は次が子音なら n 1回でも可
    t.forEach((o, j) => { if (n[j] && t[j + 1] && t[j + 1].every(x => !'aiueoyn'.includes(x[0]))) o.unshift('n'); });
    return { tokens: t, isN: n, i: 0, buf: '', typed: '', nx: false };
  }

  // 1文字入力 → 'ok' | 'miss' | 'done'
  function feed(s, c) {
    if (s.nx && !s.buf && c === 'n') { s.nx = false; s.typed += c; return 'ok'; }
    const nb = s.buf + c, o = s.tokens[s.i];
    if (!o.some(x => x.startsWith(nb))) return 'miss';
    s.typed += c; s.nx = false;
    if (o.includes(nb)) {
      s.nx = nb === 'n' && s.isN[s.i]; s.buf = '';
      if (++s.i >= s.tokens.length) return 'done';
    } else s.buf = nb;
    return 'ok';
  }

  function guide(s) {
    let r = '';
    if (s.i < s.tokens.length) {
      const o = s.tokens[s.i];
      r = (o.find(x => x.startsWith(s.buf)) || o[0]).slice(s.buf.length);
      for (let j = s.i + 1; j < s.tokens.length; j++) r += s.tokens[j][0];
    }
    return { ok: s.typed, rest: r };
  }

  return { WORDS, makeState, feed, guide };
});
