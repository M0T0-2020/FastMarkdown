# MCP ツール・CLI 連携仕様 (`mcp-tools.md`)

## 1. 接続方法

### Codex / Claude Code / Antigravity 設定例 (`mcp_config.json`)

あらかじめ `cargo install --path crates/md-cli` で `mdnotes` を `PATH`（通常 `~/.cargo/bin`）にインストールしておきます（GUI クライアント等で `PATH` が引き継がれない場合は、`"command"` に `/path/to/FastMarkdown/target/release/mdnotes` などの絶対パスを指定してください）。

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

## 2. 提供 MCP ツール（読み取り専用）

| ツール名 | 主な引数 | 説明 |
|---|---|---|
| `search_notes` | `query`, `root_ids?`, `category_ids?`, `category?`, `path_prefix?`, `limit?` | 全フォルダ横断で見出し節を検索し、スニペット・行番号・スコア・絶対パスを返す |
| `read_note` | `note_id`, `section_id?`, `max_chars?` | ノート全文または指定した見出し節の本文とメタデータを取得する |
| `list_categories` | `root_id?` | フォルダ由来・Frontmatter由来・仮想カテゴリーの一覧とノート件数を返す |
| `list_notes` | `root_id?`, `category_id?`, `category?`, `sort?`, `limit?` | 条件に一致するノートのメタデータ一覧を返す |
| `get_note_metadata` | `note_id` | ファイルパス、更新時刻、ハッシュ、カテゴリー、見出し構造（目次）を返す |
| `get_related_notes` | `note_id`, `limit?` | 同一カテゴリーや共通キーワードを持つ関連ノート一覧を返す |
| `sync_index` | `root_id?` | ディスク上の変更を再走査してインデックスを最新化する |
| `open_note` | `note_id`, `line?` | デスクトップアプリで該当ノートを開くリクエストを記録する |

## 3. CLI コマンド一覧

```bash
mdnotes roots list --json
mdnotes roots add ~/Research --name "Research" --json
mdnotes index sync --json
mdnotes search "Flow Matching" --category "TTS" --limit 20 --json
mdnotes read --id <note-id> --json
mdnotes metadata --id <note-id> --json
mdnotes categories list --json
mdnotes mcp-stdio
```
