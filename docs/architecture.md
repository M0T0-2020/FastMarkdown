# FastMarkdown アーキテクチャ設計書 (v1.0)

## 1. 設計原則

- **File-first**: ユーザーの既存ローカルフォルダを移動・複製せず直接参照し、`.md` ファイルを唯一の原本（Single Source of Truth）とする。
- **Viewer-first**: LaTeX数式（KaTeX）、GFM表・脚注、シンタックスハイライト（Shiki）、ダイアグラム（Mermaid）を高速・高品質に描画する。
- **Search-first**: SQLite FTS5 (`trigram` トークナイザ + 1〜2文字フォールバック) により、見出し節（Section）単位で日英混在の高速全文検索を提供する。
- **Agent-friendly**: デスクトップUI（Tauri）から独立した `md-core` クレートを中心に設計し、GUIを起動しなくても CLI (`mdnotes`) および MCP stdio サーバーから同一インデックスを検索・参照できる。

## 2. コンポーネント構成

```text
FastMarkdown/
├── apps/
│   └── desktop/
│       ├── src/                # React + TypeScript + Vite (Viewer / Search / Tabs / CodeMirror)
│       └── src-tauri/          # Tauri v2 IPC Commands / FileWatcher Event Bridge
├── crates/
│   ├── md-core/                # コアライブラリ（Tauri非依存）
│   │   ├── db.rs               # SQLite WAL / FTS5 スキーマ・マイグレーション
│   │   ├── parser.rs           # Frontmatter抽出・見出し節(Section)分割・SHA-256ハッシュ
│   │   ├── scanner.rs          # ルート検証・除外glob・パストラバーサル/Symlink防止・差分索引
│   │   ├── search.rs           # FTS5 trigram検索 + 1〜2文字フォールバック + ハイライトスニペット
│   │   ├── watcher.rs          # notify デバウンス監視
│   │   └── models.rs           # 共通データモデル
│   ├── md-cli/                 # CLI バイナリ (`mdnotes`)
│   └── md-mcp/                 # MCP stdio サーバー (`mdnotes mcp-stdio` / `mdnotes-mcp`)
├── tests/
│   ├── fixtures/               # 検証用Markdownコーパス（数式・日本語・Frontmatter・相対画像）
│   └── benchmarks/             # 1万件規模の検索・インデックス性能ベンチマーク
└── docs/                       # 設計・運用ドキュメント
```

## 3. マルチプロセス・データ整合性

- SQLite データベースは OS 標準のアプリデータ領域（または `MDNOTES_DB_PATH` 環境変数で指定されたパス）に配置し、登録された Markdown フォルダ内には一切ファイルを生成しない。
- `PRAGMA journal_mode = WAL;` と `PRAGMA busy_timeout = 5000;` を設定し、Tauri GUI・CLI・MCP サーバーの複数プロセスが同時に安全にアクセスできるようにする。
