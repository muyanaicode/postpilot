# PostPilot

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-muyanaicode-postpilot-af719316/badge.svg)](https://www.tensorblock.co/mcp/servers/github-muyanaicode-postpilot-af719316)

> ローカル優先のマルチプラットフォーム投稿ブラウザ拡張
> MultiPost-Extension の個人フォーク（Apache-2.0 ライセンス）

[English](../README.md) | [中文](README-zh.md) | [日本語](README-jp.md) | [Français](README-fr.md) | [한국어](README-kr.md)

## これは何か

PostPilot は MultiPost-Extension からフォークした個人用のブラウザ拡張（Chrome/Edge、Manifest V3）で、「パッケージ化されていない拡張機能を読み込む」方式でのみローカルで使用します。

- **ログイン不要・登録不要・API キー不要**：アカウント機構はなく、アカウントやプラットフォーム一覧、投稿結果を外部へ送信しません。上流のオンラインサービスへも接続しません。
- **クラウド機能は使いません**：上流の Web コンソールやオンラインエディタなどの入り口は本フォークから削除済みで、UI と投稿フローはすべて拡張機能内で完結します。
- **プラットフォームのログイン状態はブラウザのものをそのまま利用**：拡張は各プラットフォームのエディタに内容を書き込むだけで、**既定では下書きのまま**です。公開するかどうかはプラットフォーム側の画面で確認します。
- **信頼ドメイン**：明示的に許可したサイトだけが拡張の投稿 API を呼べます。既定の信頼ドメインは登録されません。

## 機能

- 動的投稿・記事・動画の 3 種類をまとめて編集し、複数プラットフォームへ配信（微信公衆号 / 視頻号 / 知乎 / 抖音 / 小紅書 / bilibili / 掘金 / CSDN / YouTube / LinkedIn など）。微博・Instagram・Facebook は対象外です。
- 投稿前のプラットフォーム適応チェック（タイトル・本文・タグ・画像）と、任意の AI 適応（自分の API キーで OpenAI 互換 API に直接接続、または自前のゲートウェイ）。
- ローカルエディタ + 投稿確認ポップアップ：各プラットフォームのタブ進行状況、再読み込み、タブを閉じる操作。ログイン状態の定期チェックと切断通知。
- カスタム Webhook 通知（飛書 / WeCom / DingTalk ボット）。バックグラウンドで実行され、Web ページを開きません。
- 記事の取り込み：現在のページから本文とカバー画像を取得して下書きを作成します。

## インストールとビルド

```bash
npx pnpm@10 install --frozen-lockfile
pnpm build            # 出力: build/chrome-mv3-prod
```

Chrome/Edge → `chrome://extensions` → 「デベロッパーモード」を有効化 → 「パッケージ化されていない拡張機能を読み込む」→ `build/chrome-mv3-prod` を選択。

開発時：`pnpm dev` の後、`build/chrome-mv3-dev` を読み込みます。

ローカル自己チェック：`node src/postpilot/selfcheck.ts`。

## 上流とライセンス

- 上流プロジェクト：[leaper-one/MultiPost-Extension](https://github.com/leaper-one/MultiPost-Extension)
- 上流と本フォークはいずれも Apache-2.0 ライセンスです。本フォークは上流の著作権表示とクレジットを保持します。詳細は [LICENSE](../LICENSE) を参照してください。
