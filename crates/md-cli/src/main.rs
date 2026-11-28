use clap::{Parser, Subcommand};
use md_core::{
    models::{CreateRootInput, ListNotesFilter, SearchQuery},
    AppCore,
};
use serde_json::json;
use std::path::PathBuf;
use std::time::Instant;

#[derive(Parser)]
#[command(
    name = "mdnotes",
    version,
    about = "FastMarkdown Knowledge Base CLI & MCP Server"
)]
struct Cli {
    /// Optional custom SQLite database path (overrides MDNOTES_DB_PATH)
    #[arg(long, global = true)]
    db: Option<PathBuf>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Manage registered local Markdown folders
    Roots {
        #[command(subcommand)]
        action: RootsCommand,
    },
    /// Synchronize search index with local folders
    Index {
        #[command(subcommand)]
        action: IndexCommand,
    },
    /// Search across all registered Markdown folders
    Search {
        /// Search query (Japanese/English full-text search)
        query: String,
        /// Filter by category or tag name
        #[arg(long)]
        category: Option<String>,
        /// Filter by root folder ID
        #[arg(long)]
        root_id: Option<String>,
        /// Filter by relative path prefix
        #[arg(long)]
        path_prefix: Option<String>,
        /// Maximum number of results
        #[arg(long, default_value_t = 20)]
        limit: usize,
        /// Output JSON
        #[arg(long)]
        json: bool,
    },
    /// List notes with optional filters
    List {
        #[arg(long)]
        category: Option<String>,
        #[arg(long)]
        root_id: Option<String>,
        #[arg(long, default_value = "mtime")]
        sort: String,
        #[arg(long, default_value_t = 50)]
        limit: usize,
        #[arg(long)]
        json: bool,
    },
    /// Read a note's Markdown content
    Read {
        /// Note ID
        #[arg(long)]
        id: String,
        /// Optional Section ID
        #[arg(long)]
        section_id: Option<String>,
        /// Maximum characters to return
        #[arg(long)]
        max_chars: Option<usize>,
        /// Output JSON
        #[arg(long)]
        json: bool,
    },
    /// Get note metadata and section outline
    Metadata {
        /// Note ID
        #[arg(long)]
        id: String,
        /// Output JSON
        #[arg(long)]
        json: bool,
    },
    /// Get related notes
    Related {
        /// Note ID
        #[arg(long)]
        id: String,
        #[arg(long, default_value_t = 10)]
        limit: usize,
        #[arg(long)]
        json: bool,
    },
    /// Manage or list categories
    Categories {
        #[command(subcommand)]
        action: CategoriesCommand,
    },
    /// Request desktop app to open a note
    Open {
        /// Note ID
        #[arg(long)]
        id: String,
        /// Optional line number to jump to
        #[arg(long)]
        line: Option<usize>,
        /// Output JSON
        #[arg(long)]
        json: bool,
    },
    /// Run Model Context Protocol (MCP) server over stdio
    McpStdio,
    /// Run synthetic corpus indexing & search performance benchmark
    Benchmark {
        /// Number of Markdown files to generate and index
        #[arg(long, default_value_t = 10000)]
        notes: usize,
        /// Output JSON
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum RootsCommand {
    /// List registered root folders
    List {
        #[arg(long)]
        json: bool,
    },
    /// Register a local folder without moving files
    Add {
        /// Folder path
        path: String,
        /// Display name
        #[arg(long)]
        name: Option<String>,
        /// Allow editing files inside this folder from the UI
        #[arg(long)]
        writable: bool,
        #[arg(long)]
        json: bool,
    },
    /// Unregister a root folder (original files are untouched)
    Remove {
        /// Root ID
        id: String,
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum IndexCommand {
    /// Scan folders and update SQLite FTS5 index
    Sync {
        /// Optional specific root ID
        #[arg(long)]
        root_id: Option<String>,
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum CategoriesCommand {
    /// List all categories and note counts
    List {
        #[arg(long)]
        root_id: Option<String>,
        #[arg(long)]
        json: bool,
    },
}

fn main() {
    let cli = Cli::parse();

    if let Commands::Benchmark { notes, json } = cli.command {
        run_benchmark(notes, json);
        return;
    }

    let core = match cli.db {
        Some(path) => AppCore::new(path),
        None => AppCore::with_default_db(),
    }
    .unwrap_or_else(|e| {
        eprintln!("Error initializing FastMarkdown Core: {e}");
        std::process::exit(1);
    });

    match cli.command {
        Commands::Roots { action } => match action {
            RootsCommand::List { json } => {
                let roots = core.list_roots().unwrap_or_else(|e| exit_err(e));
                if json {
                    println!("{}", serde_json::to_string_pretty(&roots).unwrap());
                } else if roots.is_empty() {
                    println!("No root folders registered.");
                } else {
                    for r in roots {
                        println!(
                            "[{}] {} -> {} (notes: {}, mode: {}, mcp: {})",
                            r.id,
                            r.display_name,
                            r.canonical_path,
                            r.note_count,
                            if r.read_only { "read-only" } else { "writable" },
                            if r.mcp_exposed { "exposed" } else { "hidden" }
                        );
                    }
                }
            }
            RootsCommand::Add {
                path,
                name,
                writable,
                json,
            } => {
                let (root, report) = core
                    .add_root(CreateRootInput {
                        path,
                        display_name: name,
                        read_only: Some(!writable),
                        mcp_exposed: Some(true),
                        exclude_globs: None,
                    })
                    .unwrap_or_else(|e| exit_err(e));
                if json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&json!({
                            "root": root,
                            "sync_report": report
                        }))
                        .unwrap()
                    );
                } else {
                    println!(
                        "Registered root '{}' ({}) — indexed {} notes in {}ms",
                        root.display_name,
                        root.id,
                        report.indexed_notes,
                        report.elapsed_ms
                    );
                }
            }
            RootsCommand::Remove { id, json } => {
                core.remove_root(&id).unwrap_or_else(|e| exit_err(e));
                if json {
                    println!("{}", json!({ "removed": id }));
                } else {
                    println!("Removed root {id}");
                }
            }
        },
        Commands::Index { action } => match action {
            IndexCommand::Sync { root_id, json } => {
                let report = match root_id {
                    Some(rid) => core.sync_root(&rid),
                    None => core.sync_all_roots(),
                }
                .unwrap_or_else(|e| exit_err(e));

                if json {
                    println!("{}", serde_json::to_string_pretty(&report).unwrap());
                } else {
                    println!(
                        "Sync completed in {}ms: scanned {} roots ({} files), indexed {} new, updated {}, removed {}",
                        report.elapsed_ms,
                        report.scanned_roots,
                        report.total_files,
                        report.indexed_notes,
                        report.updated_notes,
                        report.removed_notes
                    );
                }
            }
        },
        Commands::Search {
            query,
            category,
            root_id,
            path_prefix,
            limit,
            json,
        } => {
            let res = core
                .search_notes(&SearchQuery {
                    query,
                    root_ids: root_id.map(|r| vec![r]),
                    category_ids: None,
                    category,
                    path_prefix,
                    updated_after: None,
                    limit: Some(limit),
                    mcp_only: false,
                })
                .unwrap_or_else(|e| exit_err(e));

            if json {
                println!("{}", serde_json::to_string_pretty(&res).unwrap());
            } else if res.results.is_empty() {
                println!("No matches found ({}ms).", res.elapsed_ms);
            } else {
                println!(
                    "Found {} matches ({}ms, strategy: {}):",
                    res.total_matches, res.elapsed_ms, res.strategy
                );
                for hit in res.results {
                    println!(
                        "- [{}] {} > {} (line {}, score {:.2})\n  path: {}\n  snippet: {}",
                        hit.note_id,
                        hit.title,
                        hit.heading,
                        hit.line,
                        hit.score,
                        hit.absolute_path,
                        hit.snippet
                    );
                }
            }
        }
        Commands::List {
            category,
            root_id,
            sort,
            limit,
            json,
        } => {
            let notes = core
                .list_notes(&ListNotesFilter {
                    root_id,
                    category_id: None,
                    category,
                    path_prefix: None,
                    offset: 0,
                    sort: Some(sort),
                    limit: Some(limit),
                    mcp_only: false,
                })
                .unwrap_or_else(|e| exit_err(e));

            if json {
                println!("{}", serde_json::to_string_pretty(&notes).unwrap());
            } else {
                for n in notes {
                    let cats = n
                        .categories
                        .iter()
                        .map(|c| c.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", ");
                    println!(
                        "[{}] {} ({}) [{}]",
                        n.id, n.title, n.relative_path, cats
                    );
                }
            }
        }
        Commands::Read {
            id,
            section_id,
            max_chars,
            json,
        } => {
            let detail = core
                .read_note(&id, section_id.as_deref(), max_chars, false)
                .unwrap_or_else(|e| exit_err(e));
            if json {
                println!("{}", serde_json::to_string_pretty(&detail).unwrap());
            } else {
                println!("{}", detail.content);
            }
        }
        Commands::Metadata { id, json } => {
            let meta = core
                .get_note_metadata(&id, false)
                .unwrap_or_else(|e| exit_err(e));
            if json {
                println!("{}", serde_json::to_string_pretty(&meta).unwrap());
            } else {
                println!("Title: {}", meta.note.title);
                println!("Path: {}", meta.note.absolute_path);
                println!("Hash: {}", meta.note.content_hash);
                println!("Sections:");
                for s in meta.sections {
                    println!(
                        "  - [L{}-L{}] (H{}) {}",
                        s.start_line, s.end_line, s.heading_level, s.heading
                    );
                }
            }
        }
        Commands::Related { id, limit, json } => {
            let related = core
                .get_related_notes(&id, limit, false)
                .unwrap_or_else(|e| exit_err(e));
            if json {
                println!("{}", serde_json::to_string_pretty(&related).unwrap());
            } else {
                for r in related {
                    println!("[{}] {} ({})", r.id, r.title, r.relative_path);
                }
            }
        }
        Commands::Categories { action } => match action {
            CategoriesCommand::List { root_id, json } => {
                let cats = core
                    .list_categories(root_id.as_deref(), false)
                    .unwrap_or_else(|e| exit_err(e));
                if json {
                    println!("{}", serde_json::to_string_pretty(&cats).unwrap());
                } else {
                    for c in cats {
                        println!("[{}] {} ({}) — {} notes", c.id, c.name, c.kind, c.note_count);
                    }
                }
            }
        },
        Commands::Open { id, line, json } => {
            let req = core
                .request_open_note(&id, line)
                .unwrap_or_else(|e| exit_err(e));
            if json {
                println!("{}", serde_json::to_string_pretty(&req).unwrap());
            } else {
                println!(
                    "Queued open request for note {} (line: {:?})",
                    req.note_id, req.line
                );
            }
        }
        Commands::McpStdio => {
            if let Err(e) = md_mcp::run_stdio_server(&core) {
                eprintln!("MCP stdio error: {e}");
                std::process::exit(1);
            }
        }
        Commands::Benchmark { .. } => unreachable!(),
    }
}

fn run_benchmark(note_count: usize, output_json: bool) {
    let tmp = tempfile::TempDir::new().expect("Failed to create temp dir");
    let db_path = tmp.path().join("bench.sqlite3");
    let corpus_dir = tmp.path().join("corpus");
    std::fs::create_dir_all(&corpus_dir).unwrap();

    let topics = [
        ("TTS", "speech_synthesis", "Flow Matching と最適輸送による高速音声合成"),
        ("LLM", "language_model", "FlashAttention と KVキャッシュ量子化の推論速度"),
        ("Vision", "computer_vision", "Diffusion Transformer による高解像度画像生成"),
        ("Systems", "rust_systems", "SQLite FTS5 Trigram 索引と非同期ファイル監視"),
        ("Math", "optimal_transport", "連続時間確率微分方程式と Schrödinger Bridge"),
    ];

    let gen_start = Instant::now();
    for i in 0..note_count {
        let (folder, cat, desc) = topics[i % topics.len()];
        let subdir = corpus_dir.join(folder).join(format!("batch_{}", i / 200));
        std::fs::create_dir_all(&subdir).unwrap();
        let file_path = subdir.join(format!("note_{i:05}.md"));
        let content = format!(
            r#"---
title: 研究ノート #{i}: {desc}
category: {cat}
tags: [{folder}, benchmark]
---

# {desc} (#{i})

本ドキュメントはノート番号 {i} の実験記録である。

$$
\mathcal{{L}}_{{\mathrm{{CFM}}}} = \mathbb{{E}}_{{t, x_0, x_1}} \left[ \| v_\theta(x_t, t) - (x_1 - x_0) \|^2 \right]
$$

## CPU推論速度とベンチマーク結果

CPUでの推論速度は {elapsed}ms であり、メモリ使用量も安定している。
Matcha-TTS および Flow Matching の比較検証データ #{i}。
"#,
            elapsed = (i % 45) + 5
        );
        std::fs::write(file_path, content).unwrap();
    }
    let gen_ms = gen_start.elapsed().as_millis() as u64;

    let core = AppCore::new(db_path).unwrap();
    let (_root, sync_report) = core
        .add_root(CreateRootInput {
            path: corpus_dir.to_string_lossy().to_string(),
            display_name: Some("BenchmarkCorpus".to_string()),
            read_only: Some(true),
            mcp_exposed: Some(true),
            exclude_globs: None,
        })
        .unwrap();

    let queries = [
        "Flow Matching",
        "CPU推論速度",
        "量子化の推論速度",
        "Schrödinger Bridge",
        "研究ノート #420",
        "最適輸送",
        "TTS",
    ];

    let mut latencies_ms: Vec<f64> = Vec::new();
    for _round in 0..3 {
        for q in &queries {
            let t0 = Instant::now();
            let res = core
                .search_notes(&SearchQuery {
                    query: (*q).to_string(),
                    limit: Some(20),
                    ..Default::default()
                })
                .unwrap();
            let dt = t0.elapsed().as_secs_f64() * 1000.0;
            assert!(!res.results.is_empty());
            latencies_ms.push(dt);
        }
    }

    latencies_ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p50 = latencies_ms[latencies_ms.len() / 2];
    let p95_idx = ((latencies_ms.len() as f64) * 0.95).floor() as usize;
    let p95 = latencies_ms[p95_idx.min(latencies_ms.len() - 1)];

    let summary = json!({
        "notes_count": note_count,
        "corpus_generation_ms": gen_ms,
        "initial_indexing_ms": sync_report.elapsed_ms,
        "search_samples": latencies_ms.len(),
        "search_p50_ms": (p50 * 100.0).round() / 100.0,
        "search_p95_ms": (p95 * 100.0).round() / 100.0,
        "target_p95_ms": 200.0,
        "passed_p95_target": p95 < 200.0
    });

    if output_json {
        println!("{}", serde_json::to_string_pretty(&summary).unwrap());
    } else {
        println!("=== FastMarkdown Benchmark ({} notes) ===", note_count);
        println!("Corpus generation : {} ms", gen_ms);
        println!("Initial indexing  : {} ms", sync_report.elapsed_ms);
        println!("Search P50        : {:.2} ms", p50);
        println!("Search P95        : {:.2} ms (target < 200.0 ms)", p95);
    }
}

fn exit_err<E: std::fmt::Display>(err: E) -> ! {
    eprintln!("Error: {err}");
    std::process::exit(1);
}
