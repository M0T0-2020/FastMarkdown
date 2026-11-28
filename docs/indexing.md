# インデックス・検索エンジン仕様 (`indexing.md`)

## 1. 見出し節（Section）単位の分割

Markdown ファイルを単一ブロブとして扱うのではなく、`#` 〜 `######` の見出しごとに節（Section）へ分割してインデックス化する。

- 各節は `heading`（見出し文字列）、`heading_level`（1〜6、冒頭導入部は0）、`start_line`（1始まりの行番号）、`end_line`、`body` を保持する。
- これにより、検索ヒット時に「どのノートの、どの見出しの、何行目か」を正確に返却でき、AIエージェントは必要な節だけを読み込み、人間は該当見出しへ即座にジャンプできる。

## 2. SQLite スキーマと FTS5 Trigram

- `roots`: 登録フォルダ設定（`id`, `display_name`, `canonical_path`, `read_only`, `enabled`, `mcp_exposed`, `exclude_globs`）
- `notes`: ノートメタデータ（`id`, `root_id`, `relative_path`, `title`, `mtime`, `size`, `content_hash`, `frontmatter_json`, `warnings`）
- `sections`: 見出し節データ（`id`, `note_id`, `section_index`, `heading`, `heading_level`, `start_line`, `end_line`, `body`）
- `fts_sections`: `USING fts5(section_id UNINDEXED, note_id UNINDEXED, title, heading, body, tokenize='trigram')`
- `categories` / `note_categories`: `folder`（パス由来）、`frontmatter`（YAML Frontmatter由来）、`virtual`（アプリ内仮想カテゴリー）の3種を統合管理

## 3. 日本語・短文字列の検索戦略

1. **3文字以上のクエリ**:
   - FTS5 `trigram` トークナイザの `MATCH` クエリを使用。
   - `bm25(fts_sections, 0.0, 0.0, 5.0, 3.0, 1.0)` により、タイトル > 見出し > 本文の順で重み付けスコアを算出する。
2. **1〜2文字のクエリ（フォールバック）**:
   - Trigram FTS5 は3文字未満のトークンを索引しないため、自動的にパラメータ化された `LIKE` 走査へフォールバックし、タイトル一致・見出し一致・本文出現頻度から同等のスコアを計算する。
