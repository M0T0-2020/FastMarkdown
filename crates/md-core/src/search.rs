use crate::error::CoreResult;
use crate::models::{SearchHit, SearchQuery, SearchResponse};
use rusqlite::{params_from_iter, types::Value as SqlValue, Connection};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Instant;

pub fn execute_search(conn: &Connection, req: &SearchQuery) -> CoreResult<SearchResponse> {
    let started = Instant::now();
    let limit = req.limit.unwrap_or(50).clamp(1, 200);
    let raw_query = req.query.trim();

    let terms: Vec<String> = raw_query
        .split_whitespace()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let terms_lower: Vec<String> = terms.iter().map(|t| t.to_lowercase()).collect();

    let (long_terms, short_terms): (Vec<String>, Vec<String>) = terms
        .iter()
        .cloned()
        .partition(|t| t.chars().count() >= 3);

    let (mut hits, strategy) = if terms.is_empty() {
        (
            run_filter_only_query(conn, req, limit)?,
            "filter_only".to_string(),
        )
    } else if !long_terms.is_empty() {
        let fts_hits =
            run_fts5_trigram_query(conn, req, &long_terms, &short_terms, &terms_lower, limit)?;
        if fts_hits.is_empty() && needs_unicode_case_fallback(&long_terms) {
            // FTS5 trigram is case-insensitive for ASCII only; fall back when non-ASCII cased letters are present.
            (
                run_short_query_fallback(conn, req, &terms, &terms_lower, limit)?,
                "short_query_fallback".to_string(),
            )
        } else {
            let strat = if short_terms.is_empty() {
                "fts5_trigram"
            } else {
                "fts5_trigram_hybrid"
            };
            (fts_hits, strat.to_string())
        }
    } else {
        (
            run_short_query_fallback(conn, req, &terms, &terms_lower, limit)?,
            "short_query_fallback".to_string(),
        )
    };

    populate_categories_for_hits(conn, &mut hits)?;

    let total_matches = hits.len();
    let elapsed_ms = started.elapsed().as_millis() as u64;

    Ok(SearchResponse {
        results: hits,
        total_matches,
        elapsed_ms,
        strategy,
    })
}

fn needs_unicode_case_fallback(terms: &[String]) -> bool {
    terms.iter().any(|t| {
        t.chars()
            .any(|c| !c.is_ascii() && (c.is_uppercase() || c.is_lowercase()))
    })
}

fn build_common_filters(
    req: &SearchQuery,
    sql: &mut String,
    params: &mut Vec<SqlValue>,
) {
    sql.push_str(" AND r.enabled = 1 ");
    if req.mcp_only {
        sql.push_str(" AND r.mcp_exposed = 1 ");
    }

    if let Some(root_ids) = &req.root_ids {
        let non_empty: Vec<&String> = root_ids.iter().filter(|s| !s.is_empty()).collect();
        if !non_empty.is_empty() {
            sql.push_str(" AND n.root_id IN (");
            for (i, rid) in non_empty.iter().enumerate() {
                if i > 0 {
                    sql.push(',');
                }
                sql.push('?');
                params.push(SqlValue::Text((*rid).clone()));
            }
            sql.push(')');
        }
    }

    if let Some(cat_ids) = &req.category_ids {
        let non_empty: Vec<&String> = cat_ids.iter().filter(|s| !s.is_empty()).collect();
        if !non_empty.is_empty() {
            sql.push_str(
                " AND EXISTS (SELECT 1 FROM note_categories nc WHERE nc.note_id = n.id AND nc.category_id IN (",
            );
            for (i, cid) in non_empty.iter().enumerate() {
                if i > 0 {
                    sql.push(',');
                }
                sql.push('?');
                params.push(SqlValue::Text((*cid).clone()));
            }
            sql.push_str(")) ");
        }
    }

    if let Some(cat_name) = &req.category {
        let trimmed = cat_name.trim();
        if !trimmed.is_empty() {
            sql.push_str(
                " AND EXISTS (
                    SELECT 1 FROM note_categories nc
                    JOIN categories c ON c.id = nc.category_id
                    WHERE nc.note_id = n.id AND LOWER(c.name) = LOWER(?)
                ) ",
            );
            params.push(SqlValue::Text(trimmed.to_string()));
        }
    }

    if let Some(prefix) = &req.path_prefix {
        let cleaned = prefix.trim().trim_start_matches('/');
        if !cleaned.is_empty() {
            sql.push_str(" AND LOWER(n.relative_path) LIKE LOWER(?) ");
            params.push(SqlValue::Text(format!("{cleaned}%")));
        }
    }

    if let Some(after) = req.updated_after {
        sql.push_str(" AND n.mtime >= ? ");
        params.push(SqlValue::Integer(after));
    }
}

fn escape_fts5_phrase(term: &str) -> String {
    let escaped = term.replace('"', "\"\"");
    format!("\"{escaped}\"")
}

fn run_fts5_trigram_query(
    conn: &Connection,
    req: &SearchQuery,
    long_terms: &[String],
    short_terms: &[String],
    terms_lower: &[String],
    limit: usize,
) -> CoreResult<Vec<SearchHit>> {
    let fts_expr = long_terms
        .iter()
        .map(|t| escape_fts5_phrase(t))
        .collect::<Vec<_>>()
        .join(" AND ");

    let mut sql = String::from(
        r#"
        SELECT
            s.id,
            s.note_id,
            n.root_id,
            r.canonical_path,
            n.relative_path,
            n.title,
            s.heading,
            s.heading_level,
            s.start_line,
            s.end_line,
            s.body,
            n.mtime,
            bm25(fts_sections, 0.0, 0.0, 5.0, 3.0, 1.0) AS raw_bm25
        FROM fts_sections
        JOIN sections s ON s.id = fts_sections.section_id
        JOIN notes n ON n.id = s.note_id
        JOIN roots r ON r.id = n.root_id
        WHERE fts_sections MATCH ?
        "#,
    );

    let mut params: Vec<SqlValue> = vec![SqlValue::Text(fts_expr)];
    for term in short_terms {
        let like_pat = format!(
            "%{}%",
            term.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        sql.push_str(
            " AND ((s.section_index = 0 AND LOWER(n.title) LIKE LOWER(?) ESCAPE '\\') OR LOWER(s.heading) LIKE LOWER(?) ESCAPE '\\' OR LOWER(s.body) LIKE LOWER(?) ESCAPE '\\') ",
        );
        params.push(SqlValue::Text(like_pat.clone()));
        params.push(SqlValue::Text(like_pat.clone()));
        params.push(SqlValue::Text(like_pat));
    }
    build_common_filters(req, &mut sql, &mut params);
    sql.push_str(" ORDER BY raw_bm25 ASC, n.mtime DESC LIMIT ? ");
    params.push(SqlValue::Integer(limit as i64));

    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map(params_from_iter(params), |row| {
        let section_id: String = row.get(0)?;
        let note_id: String = row.get(1)?;
        let root_id: String = row.get(2)?;
        let root_canonical: String = row.get(3)?;
        let rel_path: String = row.get(4)?;
        let title: String = row.get(5)?;
        let heading: String = row.get(6)?;
        let heading_level: u8 = row.get::<_, i64>(7)? as u8;
        let start_line: usize = row.get::<_, i64>(8)? as usize;
        let end_line: usize = row.get::<_, i64>(9)? as usize;
        let body: String = row.get(10)?;
        let mtime: i64 = row.get(11)?;
        let raw_bm25: f64 = row.get(12)?;

        let score = compute_normalized_score(&title, &heading, &body, terms_lower, Some(raw_bm25));
        let (matched_line, snippet) =
            extract_line_and_snippet(start_line, &heading, &body, terms_lower);
        let abs_path = Path::new(&root_canonical)
            .join(&rel_path)
            .to_string_lossy()
            .to_string();

        Ok(SearchHit {
            id: section_id.clone(),
            section_id,
            note_id,
            root_id,
            path: format!("/{}", rel_path),
            relative_path: rel_path,
            absolute_path: abs_path,
            title,
            category: String::new(),
            categories: Vec::new(),
            heading,
            heading_level,
            line: matched_line,
            line_range: (start_line, end_line),
            snippet,
            score,
            mtime,
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    out.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(out)
}

fn run_short_query_fallback(
    conn: &Connection,
    req: &SearchQuery,
    terms: &[String],
    terms_lower: &[String],
    limit: usize,
) -> CoreResult<Vec<SearchHit>> {
    let mut sql = String::from(
        r#"
        SELECT
            s.id,
            s.note_id,
            n.root_id,
            r.canonical_path,
            n.relative_path,
            n.title,
            s.heading,
            s.heading_level,
            s.start_line,
            s.end_line,
            s.body,
            n.mtime
        FROM sections s
        JOIN notes n ON n.id = s.note_id
        JOIN roots r ON r.id = n.root_id
        WHERE 1=1
        "#,
    );

    let mut params: Vec<SqlValue> = Vec::new();
    for term in terms {
        let like_pat = format!(
            "%{}%",
            term.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        sql.push_str(
            " AND ((s.section_index = 0 AND LOWER(n.title) LIKE LOWER(?) ESCAPE '\\') OR LOWER(s.heading) LIKE LOWER(?) ESCAPE '\\' OR LOWER(s.body) LIKE LOWER(?) ESCAPE '\\') ",
        );
        params.push(SqlValue::Text(like_pat.clone()));
        params.push(SqlValue::Text(like_pat.clone()));
        params.push(SqlValue::Text(like_pat));
    }

    build_common_filters(req, &mut sql, &mut params);
    sql.push_str(" ORDER BY n.mtime DESC LIMIT ? ");
    params.push(SqlValue::Integer((limit * 3).max(100) as i64));

    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map(params_from_iter(params), |row| {
        let section_id: String = row.get(0)?;
        let note_id: String = row.get(1)?;
        let root_id: String = row.get(2)?;
        let root_canonical: String = row.get(3)?;
        let rel_path: String = row.get(4)?;
        let title: String = row.get(5)?;
        let heading: String = row.get(6)?;
        let heading_level: u8 = row.get::<_, i64>(7)? as u8;
        let start_line: usize = row.get::<_, i64>(8)? as usize;
        let end_line: usize = row.get::<_, i64>(9)? as usize;
        let body: String = row.get(10)?;
        let mtime: i64 = row.get(11)?;

        let score = compute_normalized_score(&title, &heading, &body, terms_lower, None);
        let (matched_line, snippet) =
            extract_line_and_snippet(start_line, &heading, &body, terms_lower);
        let abs_path = Path::new(&root_canonical)
            .join(&rel_path)
            .to_string_lossy()
            .to_string();

        Ok(SearchHit {
            id: section_id.clone(),
            section_id,
            note_id,
            root_id,
            path: format!("/{}", rel_path),
            relative_path: rel_path,
            absolute_path: abs_path,
            title,
            category: String::new(),
            categories: Vec::new(),
            heading,
            heading_level,
            line: matched_line,
            line_range: (start_line, end_line),
            snippet,
            score,
            mtime,
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    out.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.mtime.cmp(&a.mtime))
    });
    out.truncate(limit);
    Ok(out)
}

fn run_filter_only_query(
    conn: &Connection,
    req: &SearchQuery,
    limit: usize,
) -> CoreResult<Vec<SearchHit>> {
    let mut sql = String::from(
        r#"
        SELECT
            s.id,
            s.note_id,
            n.root_id,
            r.canonical_path,
            n.relative_path,
            n.title,
            s.heading,
            s.heading_level,
            s.start_line,
            s.end_line,
            s.body,
            n.mtime
        FROM sections s
        JOIN notes n ON n.id = s.note_id
        JOIN roots r ON r.id = n.root_id
        WHERE s.section_index = 0
        "#,
    );

    let mut params: Vec<SqlValue> = Vec::new();
    build_common_filters(req, &mut sql, &mut params);
    sql.push_str(" ORDER BY n.mtime DESC LIMIT ? ");
    params.push(SqlValue::Integer(limit as i64));

    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map(params_from_iter(params), |row| {
        let section_id: String = row.get(0)?;
        let note_id: String = row.get(1)?;
        let root_id: String = row.get(2)?;
        let root_canonical: String = row.get(3)?;
        let rel_path: String = row.get(4)?;
        let title: String = row.get(5)?;
        let heading: String = row.get(6)?;
        let heading_level: u8 = row.get::<_, i64>(7)? as u8;
        let start_line: usize = row.get::<_, i64>(8)? as usize;
        let end_line: usize = row.get::<_, i64>(9)? as usize;
        let body: String = row.get(10)?;
        let mtime: i64 = row.get(11)?;

        let snippet: String = body.chars().take(160).collect();
        let abs_path = Path::new(&root_canonical)
            .join(&rel_path)
            .to_string_lossy()
            .to_string();

        Ok(SearchHit {
            id: section_id.clone(),
            section_id,
            note_id,
            root_id,
            path: format!("/{}", rel_path),
            relative_path: rel_path,
            absolute_path: abs_path,
            title,
            category: String::new(),
            categories: Vec::new(),
            heading,
            heading_level,
            line: start_line,
            line_range: (start_line, end_line),
            snippet,
            score: 1.0,
            mtime,
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn compute_normalized_score(
    title: &str,
    heading: &str,
    body: &str,
    terms_lower: &[String],
    raw_bm25: Option<f64>,
) -> f64 {
    let title_lower = title.to_lowercase();
    let heading_lower = heading.to_lowercase();
    let body_lower = body.to_lowercase();

    let mut points = 0.0;
    for tl in terms_lower {
        if title_lower.contains(tl.as_str()) {
            points += 3.5;
        }
        if heading_lower.contains(tl.as_str()) {
            points += 2.5;
        }
        let body_matches = body_lower.matches(tl.as_str()).take(5).count();
        points += (body_matches as f64) * 0.6;
    }

    if let Some(bm) = raw_bm25 {
        let bm_pos = (-bm).max(0.1);
        points += (bm_pos / (bm_pos + 5.0)) * 2.0;
    }

    let normalized = 0.50 + 0.49 * (1.0 - (-points / 5.0).exp());
    (normalized * 100.0).round() / 100.0
}

fn extract_line_and_snippet(
    section_start_line: usize,
    heading: &str,
    body: &str,
    terms_lower: &[String],
) -> (usize, String) {
    if body.trim().is_empty() {
        return (section_start_line, heading.to_string());
    }

    for (idx, line_str) in body.lines().enumerate() {
        let ll = line_str.to_lowercase();
        if terms_lower.iter().any(|t| ll.contains(t.as_str())) {
            let exact_line = section_start_line + idx + 1;
            let trimmed = line_str.trim();
            let snippet = truncate_around_match(trimmed, terms_lower, 160);
            return (exact_line, snippet);
        }
    }

    let fallback_snippet: String = body
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect();
    (section_start_line, fallback_snippet)
}

fn truncate_around_match(text: &str, terms_lower: &[String], max_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.to_string();
    }

    let lower = text.to_lowercase();
    let first_byte_pos = terms_lower
        .iter()
        .filter_map(|t| lower.find(t.as_str()))
        .min()
        .unwrap_or(0);

    // Compute char offset on `lower` to guarantee a valid UTF-8 boundary even when case-folding changes byte length.
    let char_pos = lower[..first_byte_pos.min(lower.len())]
        .chars()
        .count()
        .min(chars.len());
    let half = max_chars / 2;
    let start = char_pos.saturating_sub(half);
    let end = (start + max_chars).min(chars.len());
    let mut slice: String = chars[start..end].iter().collect();
    if start > 0 {
        slice = format!("...{slice}");
    }
    if end < chars.len() {
        slice.push_str("...");
    }
    slice
}

fn populate_categories_for_hits(conn: &Connection, hits: &mut [SearchHit]) -> CoreResult<()> {
    if hits.is_empty() {
        return Ok(());
    }

    let mut unique_ids: Vec<&str> = Vec::with_capacity(hits.len());
    let mut seen: HashSet<&str> = HashSet::with_capacity(hits.len());
    for hit in hits.iter() {
        if seen.insert(hit.note_id.as_str()) {
            unique_ids.push(hit.note_id.as_str());
        }
    }

    let mut by_note: HashMap<String, Vec<String>> = HashMap::with_capacity(unique_ids.len());

    for chunk in unique_ids.chunks(500) {
        let mut sql = String::from(
            r#"
            SELECT nc.note_id, c.name
            FROM note_categories nc
            JOIN categories c ON c.id = nc.category_id
            WHERE nc.note_id IN (
            "#,
        );
        for i in 0..chunk.len() {
            if i > 0 {
                sql.push(',');
            }
            sql.push('?');
        }
        sql.push_str(
            r#"
            )
            ORDER BY nc.note_id, CASE c.kind WHEN 'virtual' THEN 0 WHEN 'frontmatter' THEN 1 ELSE 2 END, c.name ASC
            "#,
        );

        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(chunk.iter().copied()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for r in rows {
            let (note_id, name) = r?;
            let entry = by_note.entry(note_id).or_default();
            if !entry.contains(&name) {
                entry.push(name);
            }
        }
    }

    for hit in hits.iter_mut() {
        if let Some(names) = by_note.get(&hit.note_id) {
            hit.category = names.first().cloned().unwrap_or_default();
            hit.categories = names.clone();
        }
    }

    Ok(())
}
