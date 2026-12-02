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

## オンライン機能
- **常設の公開部屋(ひろば1〜3・各8人)**: 入室すると2人以上で自動的にカウントダウン(10秒)→45秒対戦→結果発表→次のラウンド、を繰り返します。対戦中に入った人は観戦し、次のラウンドから参加します。
- **1対1対戦**: ランダム、またはルームコードで友達と対戦します。
- **チャット**: ロビーと各部屋にあります(1発言100文字まで、約1発言/秒、同文の連投は無視)。履歴は直近40件をサーバーのメモリに保持します(全員が切断してサーバーが休止すると消えます)。

## チート対策
- クライアントが送るのは「押したキー1文字」だけ。判定・得点・次の単語はサーバー(Durable Object)が管理
- 打鍵は秒間20打まで(超過分は無効。`src/worker.js` の `KEYS_PER_SEC`)
- 不正な入力・開始前/終了後の入力・Origin違いの接続・イベント洪水は拒否
