# FastMarkdown (`mdnotes`)

**Viewer-First / Search-First / File-First / Agent-Friendly** なローカル Markdown ビューア兼ナレッジ管理デスクトップアプリ。

既存のローカル Markdown フォルダを移動・複製せず複数登録でき、LaTeX 数式（KaTeX）・GFM 表・コードハイライト（Shiki）・Mermaid ダイアグラムを高速・高品質に描画します。さらに、デスクトップ UI から独立した Rust コアエンジン (`md-core`) と SQLite FTS5 Trigram インデックスにより、**Codex・Antigravity・Claude Code** などの外部コーディングエージェントから CLI / MCP 経由で同じ知識ベースを直接検索・参照できます。

---

## 1. アーキテクチャとリポジトリ構成

```text
FastMarkdown/
├── apps/
│   └── desktop/
│       ├── src/                # React + TypeScript + Vite (Viewer / Search / Tabs / CodeMirror 6)
│       └── src-tauri/          # Tauri v2 デスクトップバックエンド & FileWatcher イベント連携
├── crates/
│   ├── md-core/                # Tauri非依存の共通Rustライブラリ (SQLite FTS5 / Parser / Scanner / Watcher)
│   ├── md-cli/                 # UI不要のCLIバイナリ (`mdnotes`)
│   └── md-mcp/                 # MCP stdio サーバー (`mdnotes mcp-stdio` / `mdnotes-mcp`)
├── tests/
│   ├── fixtures/               # 検証用サンプル研究ノート (Matcha-TTS / Flow Matching / Attention 等)
│   └── benchmarks/             # 1万件規模のインデックス・検索性能ベンチマーク仕様
└── docs/                       # 詳細設計ドキュメント (architecture / indexing / mcp-tools / security)
```

---

## 2. 環境要件（Node.js 脆弱性対策・パッケージ管理）

- **Node.js**: セキュリティ脆弱性対策のため **`26.12.1` 以上**（または `24.22.1` 以上 / `22.23.4` 以上）を使用します。
- **パッケージマネージャ**: `pnpm`
- **Rust**: `1.80+` (`cargo`, `rustc`)

---

## 3. セットアップ・ビルド手順

```bash
# 1. フロントエンド依存パッケージのインストール
pnpm install

# 2. Rust Core 単体・結合テストの実行
cargo test --workspace

# 3. CLI (`mdnotes`) および MCP サーバーのリリースビルド
cargo build --release -p md-cli -p md-mcp

# (推奨) `mdnotes` コマンドを PATH (`~/.cargo/bin`) にインストール（MCP 設定用）
cargo install --path crates/md-cli

# 4. フロントエンド (React + Vite) のビルド
pnpm build

# 5. Tauri デスクトップアプリのビルド
pnpm tauri:build
```

---

## 4. CLI (`mdnotes`) の使い方

デスクトップ画面を開かなくても、ターミナルや外部エージェントから直接検索・参照・同期が可能です。

```bash
# ローカルフォルダの登録（元ファイルは移動・変更されません）
./target/release/mdnotes roots add ./tests/fixtures --name "ResearchNotes" --writable

# 登録フォルダ一覧の確認
./target/release/mdnotes roots list

# インデックスの手動同期
./target/release/mdnotes index sync --json

# 横断全文検索（日本語FTS5 Trigram + 1〜2文字フォールバック対応）
./target/release/mdnotes search "Flow Matching" --category "speech_synthesis" --limit 20 --json

# ノート本文・メタデータの取得
./target/release/mdnotes read --id <note-id> --json
./target/release/mdnotes metadata --id <note-id> --json

# 10,000件コーパスの性能ベンチマーク実行
./target/release/mdnotes benchmark --notes 10000 --json
```

---

## 5. 外部コーディングエージェント (MCP) 接続設定

まず `cargo install --path crates/md-cli` で `mdnotes` を `PATH`（通常 `~/.cargo/bin`）にインストールします。その後、Codex、Antigravity、Claude Code などの MCP 設定ファイルに以下を追加することで、`search_notes`, `read_note`, `list_categories`, `list_notes`, `get_note_metadata`, `get_related_notes`, `sync_index`, `open_note` の各ツールが利用可能になります。

```json
{
  "mcpServers": {
    "mdnotes": {
      "command": "mdnotes",
      "args": ["mcp-stdio"]
    }
  }
}
```

> **Note:** macOS などの GUI クライアントで `~/.cargo/bin` に `PATH` が通らない場合や、`cargo install` を行わずリポジトリ内バイナリを直接使う場合は、`"command"` に絶対パスを指定してください（例: `which mdnotes` で確認したパス、または `<FastMarkdownのクローン先>/target/release/mdnotes`）。
