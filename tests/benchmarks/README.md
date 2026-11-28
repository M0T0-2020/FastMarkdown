# FastMarkdown Performance Benchmarks

## Running the 10,000-Note Benchmark

FastMarkdown includes a built-in synthetic corpus generator and FTS5 Trigram search benchmark in the `mdnotes` CLI:

```bash
cargo run --release -p md-cli -- benchmark --notes 10000 --json
```

### Target Metrics (v1.0)
- **Corpus Size**: 10,000 Markdown files (Japanese + English + LaTeX + Frontmatter)
- **Search Response Latency (P95)**: `< 200 ms`
- **Short Query Fallback (1-2 chars)**: Supported via automatic fallback
