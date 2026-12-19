# kiokuflow

[サービス名・ドメインの移行手順](docs/architecture/rebranding.md)

**ドキュメントを読み、線を引き、選んだ AI に聞く — すべてあなた自身の Google Drive の中で。**

Drive の PDF・EPUB・Markdown を開き、気になった一節をハイライトして、その場にメモを貼る。ハイライトもメモも、ダッシュボードもチャット履歴もワークフローも、すべて *あなたの* Drive にある普通のファイルです。だから AI はそのすべてを読めるし、あなたはいつでも全部を持って出ていけます。RAGの検索用抜粋とembeddingは、ローカル実行ではディスク、有料ホスティング版ではFirestoreに保存します。セルフホスト可能。

**[kiokuflow.net で今すぐ試す →](https://kiokuflow.net)** · [English README](./README.md)

![kiokuflow](./public/images/cap.png)

## kiokuflow でできること

### 読んだドキュメントと、そこに書いたメモを一体に

PDF・EPUB・Markdown・テキスト・画像を、メインビューアでもダッシュボードの **File ウィジェット**でも開き、文章を選択して右クリック →「メモに追加」。ドキュメントごとに専用のメモタイムラインが付きます。同じメニューの「AIに相談」を選ぶと、選択した文章をチャットの下書きに引用できます。

- **引用アンカー付きハイライト** — 選択した引用が前後の文脈とともに記録され、CSS Custom Highlight API で本文上にハイライト表示されます。アンカーは引用文字列が主体なので、ドキュメントの編集や EPUB のリフローでも失われません。
- **双方向ジャンプ** — ハイライトをクリックするとメモへ、メモ内の引用をクリックすると本文の該当箇所へジャンプします。
- **本格的なタイムライン** — WYSIWYG / 生 Markdown 両対応のコンポーザー、ピン留め・編集・削除、IDE で開ける wiki リンク。パネルは細いレールに折り畳めるので、ハイライトを表示したまま読み進められます。
- **プレーンな Markdown 保存** — メモは Drive の `Dashboards/Memos/` 配下にある普通の Markdown ファイル。ポータブルで検索も同期も自由 — ただのファイルなので、チャットや RAG からも参照できます。

組み込みの pdf.js ビューア（テキスト選択・ページナビ・ズーム）とクライアントサイド EPUB リーダー（フォントサイズ・ページ幅調整）により、メモを付けたいドキュメントをそのまま快適に読めます。


### 自分のファイルで組み立てるダッシュボード

ホーム画面はドラッグ＆ドロップのウィジェットグリッドです。メモ付きのファイルビューア、メモ一覧、フォルダ内 Markdown への Obsidian 風 **Base** クエリ、ステータス変更を元の Markdown に書き戻すカンバン、タイムラインマイクロブログ、暗号化された Secret Manager、ワークフローの実行結果、Web 埋め込みを自由に配置できます。ダッシュボードは複数作成でき、ひとつをホームに固定可能。それぞれ Drive 上の `.dashboard` ファイルとして保存され、レンダリング表示と生 YAML を切り替えて編集できます。

![ダッシュボード](./public/images/dashboard.png)

### 最初から文脈を持っている AI

Gemini・OpenAI・OpenRouter・OpenCode Goを選んでストリーミングチャットができ、モデルに応じてツールやファイル添付を利用できます。Geminiは画像生成にも対応し、あなたのファイルを直接読み・検索し・作成し・更新します。**RAG** による意味検索、Markdown ナレッジベースを束ねた **OKF バンドル**、**MCP** による外部ツール接続、再利用可能な **Agent Skills** を組み合わせ、ブラウザ上で実行され結果をリアルタイムに流す**ビジュアルワークフロー**で自動化まで繋げられます。

![ビジュアルワークフローエディタ](./public/images/visual_workflow.png)

### あなたのデータは、あなたの管理下に

チャット履歴・ワークフロー・設定・編集履歴は、すべてあなた自身の Google Drive の `kiokuflow/` フォルダに保存されます。RAGの検索用インデックスはローカルではJSONとFloat32バイナリ、有料ホスティング版ではFirestoreに保存し、元のファイルから再構築できます。任意でハイブリッド RSA + AES 暗号化を有効にでき、単体で動く Python 復号スクリプトも同梱しているので、kiokuflow なしでも自分のデータを読めます。

kiokuflow はオフラインファーストです。ファイルは IndexedDB にキャッシュされて即座に開き、ネットがなくても編集でき、同期は Push/Pull で自分のタイミングで行えます。MD5 による競合検出、差分表示付きの解決ダイアログ、Driveの編集履歴やブラウザ内のバックアップからの復元に対応しています。同じ `_sync-meta.json` 形式を [Obsidian プラグイン](https://github.com/takeshy/obsidian-gemihub)も扱うため、Vault と kiokuflow で同じ Drive フォルダを共有できます。

![Push/Pull 同期](./public/images/push_pull.png)

## 機能一覧

**読書とメモ** — Markdown・PDF・EPUB・テキスト・画像に対するドキュメント単位のメモタイムライン、引用アンカー付き双方向ハイライト、プレーン Markdown 保存 · pdf.js PDF ビューア · クライアントサイド EPUB リーダー · メモを付けた全ドキュメントを俯瞰する Memo List ウィジェット

**ダッシュボード** — Undo/Redo・ワンクリック整列・複数ダッシュボード・ホーム固定に対応したドラッグ＆ドロップグリッド · File / Memo List / Base（`.base` クエリをテーブル・カード・リストで表示）/ Kanban（`.kanban` YAML、ドラッグでのステータス変更を Markdown に書き戻し）/ Secret Manager / Timeline / ワークフロー出力（自動更新可）/ Web ウィジェット

**AI チャット** — Gemini・OpenAI・OpenRouter・OpenCode Goによるストリーミングチャット。OpenAI・OpenRouter・OpenCode Goはモデル情報を取得して複数選択可能（ツール・添付の対応はモデルによる）· 音声選択・割り込み・ミュート・会話記録・ファイル参照／RAG検索に対応したGemini／OpenAI Live会話モード · Gemini画像生成 · `{content}` / `{selection}` / `@file` テンプレートとコマンド別のモデル・ツール上書きを持つスラッシュコマンド · チャットからの `/run @workflow.yaml`

**ナレッジ** — ローカルディスクRAG（ホスティング版では有料Firestore RAG）。RAGごとにGemini／OpenAIのembeddingモデルとTop Kを選択し、標準ONのBM25＋ベクトルhybrid検索と、任意のリランキング（OFF／Jev／Gemini Decisions API）・「一致するまで検索」を利用可能 · チャットごとに選べる OKF ナレッジバンドル · MCP サーバーのツール化（OAuth 対応、インタラクティブな MCP Apps）· Agent Skills（カタログからワンクリック導入できる外部スキルを含む）· GitHub からインストール、あるいはローカル開発できるプラグイン

**検索** — ファイル名・パス検索と内容検索をタブで切り替え · 単語は端末に保存した本文の通常検索、文章はローカルまたは有料ホスティング版でサーバー同期済みRAG検索 · 結果からあいまい検索を追加可能

**編集** — WYSIWYG Markdown エディタ（wysimark-lite）· Obsidian 互換 JSON Canvas · ファイルとワークフローの差分ベース編集履歴 · ドキュメントの公開 URL 発行 · ファイル・チャット履歴・ワークフローログの暗号化

**Wiki リンク** — Markdown のソース編集で `[[` を入力するとノートを選択でき、ツリーからファイルをドラッグすると埋め込めます。同名のノートは `[[案件/計画]]` のようにパスで区別します。ツリーでの名前変更や移動に合わせて、キャッシュ済みの Markdown 内で参照先が特定できるリンクを更新し、編集履歴に記録します。プレビューは最大3階層のノート、Canvas の簡易表示、`![[資料.pdf#page=3]]` のような PDF のページ指定に対応します。

**自動化** — 26 種の基本ノード（対象の有料プランではSheetsノードを追加）、ブラウザ・サーバー実行、YAML インポート/エクスポート、リアルタイム実行ログを備えたビジュアルワークフローエディタ · 自然言語からのワークフロー生成（ストリーミング差分プレビュー付き）

**AI Decision**（`decision`）ノードで、テキストの真偽・スコア・選択肢・確率の判定や、複数質問の一括判定ができます。結果を変数に保存し、判定に応じて分岐できます。一括判定は次のノードへ進み、保存した回答を `if` で確認できます。チャット／Vertex のモデルとは独立して `gemini-decision-2`・Jev・OpenRouter を選択し、各プロバイダの設定済み・ロック解除済みAPIキーを使います。YAML の例は [decision ノードリファレンス](./docs/workflows/workflow_nodes.md#decision)を参照してください。

**チーム** — Cloud Storage と Vertex AI 上の組織プロジェクト。メンバーロール、メンバー別 AI 予算、プロジェクト単位のダッシュボードとワークフロー

**その他** — カスタマイズ可能なキーボードショートカット · アプリ内で最新に保たれる Gemini / Gemma モデル選択 · 暗号化シークレット管理 · 復元可能なゴミ箱 · 日本語 / 英語 UI

<details>
<summary>スクリーンショットをもっと見る</summary>

**ダッシュボードのウィジェット** — カンバン、ワークフロー出力、タイムライン、Base ビュー設定、編集操作。






**Secret Manager** — RSA + AES で暗号化した値を、Drive フォルダ内の自己完結した `.encrypted` ファイルとして管理。復号前でも名前や可視メタデータで検索できます。



**オントロジー** — チャットの「知識 ＋」→「会員割引のサンプルを試す」→「ローカルで判定」で、API キーなしで5件のテストを実行できます。[サンプル](docs/examples/member-discount-ja.md)を「保存してチャットで使用」で選択するか、`ontology.md` を含む OKF バンドルを選ぶと、チャットから判定できます。「オントロジーを作成」→「AI で下書き」で独自のルールも作れます。

**ナレッジとスキル** — チャットでの OKF バンドル利用、AI によるバンドル作成、ワンクリック導入の外部スキル。



![外部スキル](./public/images/external_skills.png)

**ワークフロー** — ノード編集、実行ログ、AI 生成。


![ワークフロー実行](./public/images/workflow_execution.png)

**組織** — 共有プロジェクト、メンバー管理、プロジェクトダッシュボード。

![組織プロジェクト](./public/images/organization_general.png)
![組織設定](./public/images/organization_settings.png)
![共有プロジェクトのダッシュボード](./public/images/organization_dashboard.png)

**ファイル** — 公開・履歴・暗号化・ダウンロードを備えた右クリックメニュー、Canvas 編集。



</details>

## MarkdownとTimelineのAIマージ

Google Drive との同期で同じノートが両方で編集されていたら、どちらか一方を選ぶ前に、両方の変更を取り込んだ案を確認できます。

1. 競合画面で対象ファイルの **マージ案を作成** を押します。
2. ローカル版とリモート版それぞれとの差分を確認し、必要ならマージ案を直接編集します。
3. **マージ案を採用** を選び、ほかの競合も確認してから **すべて解決** を押します。

![会議メモのマージ案。ローカルで指定した開始時刻とDriveで追加した資料準備の依頼を両方保持](docs/images/merge-ja.png)

*サンプルデータと模擬のAI応答を使ったWeb版の表示例です。ローカルで加えた「10時」と、Driveで加えた「資料を準備してください。」が両方残ります。*

**LLM未設定でも**、通常の同期と手動での解決は使えます。前回同期時の版が見つかれば、別の行や別の投稿への変更は端末内で統合できます。AIに送信するのは編集が重なった箇所だけです。利用料が発生する場合があります。

「設定」→「同期」→「MarkdownのAIマージ」の初期値は **確認あり** です。**自動** では競合画面を開いたときに処理を開始し、双方の追記を組み合わせた結果とAIの案が完全に一致した場合だけ、その案を自動適用します。**オフ** にすると作成ボタンを非表示にできます。暗号化ファイル、元の版が見つからない場合、AIが必要でも使えない場合は、手動で残す版を選んでください。

**元に戻すには**、このブラウザの「編集履歴」からマージ直前のローカル版を復元し、Drive に反映するには Push します。スナップショットはファイルごとに最新1件だけ保存され、ブラウザのサイトデータを消すと失われます。

## はじめかた

いちばん手軽なのはホスティング版です。**[kiokuflow.net](https://kiokuflow.net)** に Google でサインインし、**設定 → 一般**で最初に暗号化用の鍵を作成し（パスワードは秘密鍵の解除用で、APIキーの保存には不要です）、一番左の**AIプロバイダー**で利用するAPIキーを登録します。使用するプロバイダーは設定タブ上部で選択します。KakerattaとBlueskyは**外部連携**、コマンドとショートカットは同じ設定タブにまとまっています。

旧GemiHubの登録がある方には、ログイン後に**設定 → 旧環境からの引き継ぎ**（[`/settings/migration`](https://kiokuflow.net/settings/migration)）を表示します。全端末の変更を旧環境でPushしてから開始してください。ノート・添付・履歴・設定・暗号鍵を新しいDriveフォルダへコピーし、元のノート・添付は残し、検証後に旧設定だけをゴミ箱へ移します。中断後は同じ画面で再開できます。復号パスワードは共通で、RAG索引・公開リンク・外部同期は新しいファイルIDに合わせて確認・再登録が必要です。

自分で動かす場合:

```bash
git clone https://github.com/takeshy/kiokuflow.git
cd kiokuflow
npm install
cp .env.example .env   # OAuth 認証情報と SESSION_SECRET を記入
npm run dev            # http://localhost:8132
```

必要なものは Node.js 24+、Google Cloud の OAuth クライアント、利用するAIプロバイダーの認証情報（または個人Vertex AIの前払い残高）です。RAGはGeminiまたはOpenAIのembeddingキーを設定・解除し、**設定 → RAG**でインデックスを作成・同期します。RAGごとにhybrid検索（標準ON）、Top K、リランキングのOFF（標準）／Jev／Gemini Decisions APIを選択できます。Geminiは解除済みGeminiキー、Jevは**AIプロバイダー → Jev**の直接キーまたはOpenRouterを使います。点数は0〜3で、「一致するまで検索」は40候補ずつ最大1,000候補を調べ、キーワード一致は1点以上、ベクトルのみは2点以上で停止します。採点失敗時は警告付きで元の検索結果を返し、採点できないメディアの順位を保持します。Cloud プロジェクトの作成、OAuth 同意画面、`drive.file` スコープの意味、環境変数、Docker / 本番ビルドまでの詳細な手順は **[docs/architecture/self-hosting.md](./docs/architecture/self-hosting.md)** にまとめてあります。

## プラン

kiokuflow は MIT ライセンスで、自分のAIプロバイダーのキーで基本機能を無料で使えます。プロバイダーのAPI利用料は別途かかり、ホスティング版のFirestore RAGにはkiokuflowの有効な有料プランが必要です。ローカル実行では契約不要で個人向けPremium機能とディスク保存のRAGを使えます。組織・Vertex AI・公開サイト・予定実行・KakerattaのTimeline同期はローカルでは対象外です。ホスティング版には有料プランが 3 つあります（詳細は [docs/architecture/premium.md](docs/architecture/premium.md)）。

| | 無料 | Lite — 月額 ¥300（約 $2） | Pro — 月額 ¥3,000（約 $20） | Business — 月額 ¥7,500（約 $50）／組織単位 |
|---|---|---|---|---|
| 基本の読書・編集・ダッシュボード・チャット | ✓ | ✓ | ✓ | ✓ |
| 個人Driveへのアップロード上限 | 1ファイル5 GB | 1ファイル5 GB | 1ファイル5 GB | 1ファイル5 GB |
| 外部同期トークン（Obsidian / Desktop） | ✓ | ✓ | ✓ | ✓ |
| PDF 生成・一時編集 URL | — | ✓ | ✓ | ✓ |
| Firestore hybrid RAG・RAGごとのTop K・任意のJev／Geminiリランキング | — | ✓ | ✓ | ✓ |
| Interactions API チャット | — | ✓ | ✓ | ✓ |
| [Kakeratta の担当への回答](docs/integrations/kakeratta.md) | kiokuflow の画面を開いている間 | 画面を閉じても動作 | 画面を閉じても動作 | 画面を閉じても動作（個人 Drive） |
| [Kakeratta と Timeline 同期](docs/integrations/kakeratta.md) | — | 投稿・スレッド・担当名 | 投稿・スレッド・担当名 | 個人 Drive |
| スケジュール実行 + `web/` からのページ配信（`{slug}.kiokuflow.net`） | — | — | ✓（自分のDriveから配信） | ✓（CDN・カスタムドメイン・ワークフローAPIも） |
| Google Sheets ワークフローノード | — | — | — | ✓ |
| Cloud Storage + Vertex AI の共有組織 | — | — | — | 100 GB・月 $30 の AI 利用枠込み |

Gemini API キーを自分で用意したくない場合は、設定で**パーソナル Vertex AI** を有効にすると、kiokuflow の Vertex 接続でチャットが動きます。料金は $10（¥1,500）単位で前払いする残高から消費され、有効期限はなく、どのプランでも利用できます。Business の月 $30 の AI 利用枠も同じ方法で追加購入できます。

Businessの共有プロジェクトはCloud Storageにファイル、Firestoreにメタデータを保存し、チャットはVertex AIで動きます。個人の元ファイルはDriveに残り、RAGの抜粋とembeddingはローカルではディスク、ホスティング版ではFirestoreに保存します。質問と必要な内容は、選択したAI・embeddingプロバイダーと、リランキング選択時にはGemini Decisions API・Jev・OpenRouterのいずれかへ送信します（[docs/architecture/mounts.md](docs/architecture/mounts.md)）。

## ドキュメント

ドキュメントは [`docs/`](./docs/) に OKF バンドルとして整理されています（目次は [docs/index.md](./docs/index.md)）。英語版のみです。

| トピック | ドキュメント |
|---------|-------------|
| チャット & AI | [features/chat.md](./docs/features/chat.md) |
| ダッシュボード（ウィジェット・メモ） | [features/dashboard.md](./docs/features/dashboard.md) |
| エディタ | [features/editor.md](./docs/features/editor.md) |
| 検索 | [features/search.md](./docs/features/search.md) |
| 同期 & オフラインキャッシュ | [features/sync.md](./docs/features/sync.md) |
| 編集履歴 | [features/history.md](./docs/features/history.md) |
| MCP | [integrations/mcp.md](./docs/integrations/mcp.md) |
| プラグイン | [integrations/plugins.md](./docs/integrations/plugins.md) |
| RAG | [integrations/rag.md](./docs/integrations/rag.md) |
| Agent Skills | [integrations/skill.md](./docs/integrations/skill.md) |
| OKF ナレッジソース | [references/OKF.md](./docs/references/OKF.md) |
| ワークフロー実行エンジン | [workflows/workflow_execution.md](./docs/workflows/workflow_execution.md) |
| ワークフローノードリファレンス | [workflows/workflow_nodes.md](./docs/workflows/workflow_nodes.md) |
| セルフホスト | [architecture/self-hosting.md](./docs/architecture/self-hosting.md) |
| ストレージマウントと AI プロバイダ | [architecture/mounts.md](./docs/architecture/mounts.md) |
| インフラ | [architecture/infrastructure.md](./docs/architecture/infrastructure.md) |
| 有料プラン | [architecture/premium.md](./docs/architecture/premium.md) |
| 暗号化 | [architecture/encryption.md](./docs/architecture/encryption.md) |
| ユーティリティ（右クリックメニュー・ゴミ箱・コマンド） | [architecture/utils.md](./docs/architecture/utils.md) |

## アーキテクチャ

| レイヤー | 技術 |
|---------|------|
| フロントエンド | React 19, React Router 7, Tailwind CSS v4, Mermaid |
| バックエンド | React Router サーバー（SSR + API ルート） |
| AI | Gemini／Vertex AI、OpenAI Responses・Realtime、OpenRouter、OpenCode Go、任意のJev／GeminiによるRAGリランキング |
| ストレージ | Google Drive API（デフォルトマウント）、Cloud Storage（組織プロジェクト）、Firestore |
| 認証 | Google OAuth 2.0 → セッションクッキー |
| インフラ | Compute Engine (shared VM), Cloud Build, Artifact Registry, Cloud DNS, Certificate Manager, Cloud Scheduler, Global HTTPS LB + CDN |
| エディタ | wysimark-lite（Slate ベース WYSIWYG） |

## 謝辞

kiokuflow 組み込みの Markdown / Base / Canvas Agent Skills は、[kepano/obsidian-skills](https://github.com/kepano/obsidian-skills) を参考に作成を始めました。対応するファイル形式のサポートは、公開されている形式・挙動の説明をもとに独自に実装したもので、Obsidian のソースコードは含んでいません。Base は独立した標準仕様ではなく互換フォーマットとして扱っています。Canvas はオープン仕様である [JSON Canvas](https://jsoncanvas.org/) に準拠しています。

WYSIWYG Markdown エディタには [takeshy/wysimark-lite](https://github.com/takeshy/wysimark-lite)（[portive/wysimark](https://github.com/portive/wysimark) の軽量フォーク）を使用しています。Steph Ango 氏（@kepano）、Wysimark の作者・コントリビューター、JSON Canvas のメンテナの皆さまに感謝します。著作権とライセンスの詳細は [Third-Party Notices](THIRD_PARTY_NOTICES.md) を参照してください。

kiokuflow は独立したプロジェクトであり、Obsidian と提携・承認・後援関係にはありません。

## ライセンス

MIT


### チャットの履歴と Live 音声会話

画像を貼り付けて送信でき、過去の質問は添付ごと新しいチャットで編集できます。「設定 → 一般」で毎回送る過去のメッセージ数を指定できます。Gemini Decisions または Jev を選ぶと、そのメッセージに合うスキル・OKF・MCP サーバーを追加します。

「チャット → Live」では、個人のAPIキーを登録したGemini・OpenAIをテキストチャットとは別に選べます。声や音声機器を選んで開始すると、チャット欄でミュート・停止・設定変更・再開ができます。ファイル参照、RAG検索、Markdownノートの作成・編集は個別に選択できます。変更前に差分を確認するか、通話中に自動承認する範囲を指定できます。Gemini LiveでGoogle検索を使った通話の文字起こしは履歴に残りません。

「設定 → AIプロバイダー → ウェブ検索」で **Tavily**・**Brave Search** のキーを保存すると、テキストチャットとLiveでそれぞれ検索先を選べます。検索語は選択先に送信され、別途料金がかかる場合があります。

## MCP の承認と read-only ツール

MCPツールが返した画像はチャットに表示され、画像入力に対応したモデルが同じターンで読み取れます。ワークフローでは `mcp` ノードの `saveImageTo: photos` と次の `command` の `attachments: photos` で画像を渡せます。ファイルやリンク先のリソースは `saveFileTo: files` で受け取り、`drive-save` に `source: files` と `path: Exports/` を指定して保存できます。

MCP ツールは初期状態では実行ごとに承認が必要です。承認画面でサーバー名・ツール名・実行引数を確認し、「今回だけ許可」「このツールを常に許可」「拒否」を選べます。画面を閉じた場合も拒否になります。サーバー設定の「常に承認」は初期状態ではオフです。オンにするとそのサーバーの全ツールを承認なしで実行できます。個別に許可したツールは設定の許可リストから削除できます。ワークフローの `command` / `mcp` ノードで `confirm: "false"` を指定すると、自動実行を含め、そのノードの MCP 承認を省略します。その後の MCP App 操作には通常のサーバー設定が適用されます。read-only モードでは組み込みの読み取り・一覧・検索のみが使え、タイムライン追記を含む書き込みは禁止されます。外部 MCP やスキル内のワークフローはそれぞれの権限設定に従います。接続テスト中は編集操作が無効になり、失敗時のエラーを確認して修正できます。

## 本番環境

本番は `geminihub-486523` の4GiB共有 Compute Engine VM `shared-apps` で、Kakeratta・Geo MCP と同居します。既存の HTTPS ロードバランサ、OAuth、セッション秘密値、Firestore・ストレージを使い続けます。`cloudbuild.yaml` は IAP 経由で VM を更新します。旧 Cloud Run は復旧用に最小インスタンス0で保持します。運用・復旧手順は `../kakeratta/infra/shared-vm/README.md` を参照してください。

Googleログインは非機密の `drive.file` のみを要求します。Google Calendar・Gmail連携と通知メールは削除しました。ローカルの予定・メモは引き続き利用できます。Googleの同意画面にアプリ名・ロゴを表示するブランド審査は別です。
