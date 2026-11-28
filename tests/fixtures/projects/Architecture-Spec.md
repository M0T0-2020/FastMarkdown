---
title: FastMarkdown ローカル検索・MCP 連携仕様メモ
categories: [Architecture, Rust]
tags: [SQLite, FTS5, MCP]
---

# アーキテクチャ概要

本ノートは **FastMarkdown (`mdnotes`)** の設計メモである。

## SQLite FTS5 Trigram 索引

日本語の部分一致検索を高速に行うため、SQLite の `fts5` で `tokenize='trigram'` を利用する。
また、`1〜2文字` の短いキーワード（例：`AI`、`図`、`表`）でも検索漏れが起きないようフォールバック検索を実装する。

## エージェント連携

Codex、Antigravity、Claude Code から `search_notes` や `read_note` を呼び出して知識ベースを横断参照できる。
