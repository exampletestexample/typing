# 藍打 (タイピング対戦)

Cloudflare Workers + Durable Objects(WebSocket)で動くオンライン対戦タイピングゲームです。
`public/index.html` を直接開けば、サーバーなしでソロプレイ(オフライン)もできます。

## GitHub 連携でデプロイ(Workers Builds)
1. このフォルダの中身をGitHubリポジトリのルートにpushする
2. Cloudflareダッシュボード → **Workers & Pages** → **Create application** → **Import a repository**
3. GitHubを接続してこのリポジトリを選ぶ
4. ビルド設定はそのまま(Deploy command: `npx wrangler deploy`)で **Save and Deploy**
5. 以降は `main` にpushするたびに自動デプロイされます

`wrangler.jsonc` の `name` がWorkersの名前になります。ダッシュボード側の名前と一致させてください。

## ローカル確認
```
npm install
npm run dev     # http://localhost:8787
```

## チート対策
- クライアントが送るのは「押したキー1文字」だけ。判定・得点・次の単語はサーバー(Durable Object)が管理
- 打鍵は秒間20打まで(超過分は無効。`src/worker.js` の `KEYS_PER_SEC`)
- 不正な入力・開始前/終了後の入力・Origin違いの接続・イベント洪水は拒否
