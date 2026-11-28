use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

#[derive(Debug, Clone)]
pub struct ParsedSection {
    pub section_index: usize,
    pub heading: String,
    pub heading_level: u8,
    pub start_line: usize,
    pub end_line: usize,
    pub body: String,
}

#[derive(Debug, Clone)]
pub struct ParsedMarkdown {
    pub title: String,
    pub frontmatter_json: Value,
    pub frontmatter_categories: Vec<String>,
    pub sections: Vec<ParsedSection>,
    pub content_hash: String,
}

pub fn compute_sha256(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let result = hasher.finalize();
    let mut out = String::with_capacity(64);
    for &b in &result {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn parse_markdown_document(raw_text: &str, fallback_title: &str) -> ParsedMarkdown {
    parse_markdown_with_hash(raw_text, fallback_title, compute_sha256(raw_text.as_bytes()))
}

pub(crate) fn parse_markdown_with_hash(raw_text: &str, fallback_title: &str, content_hash: String) -> ParsedMarkdown {
    let text = raw_text.strip_prefix('\u{feff}').unwrap_or(raw_text);
    let lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();

    let (frontmatter_json, frontmatter_categories, fm_title, body_start_idx) =
        extract_frontmatter(&lines);

    let mut sections: Vec<ParsedSection> = Vec::new();
    let mut first_h1: Option<String> = None;
    let mut first_any_heading: Option<String> = None;

    let mut in_fence = false;
    let mut fence_marker = "";

    let mut current_heading = String::new();
    let mut current_level: u8 = 0;
    let mut current_start_line: usize = body_start_idx + 1;
    let mut current_lines: Vec<&str> = Vec::new();

    for (idx, &line) in lines.iter().enumerate().skip(body_start_idx) {
        let line_no = idx + 1;
        let trimmed = line.trim_start();

        // Check fenced code blocks (``` or ~~~)
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let marker = if trimmed.starts_with("```") { "```" } else { "~~~" };
            if !in_fence {
                in_fence = true;
                fence_marker = marker;
            } else if trimmed.starts_with(fence_marker) {
                in_fence = false;
                fence_marker = "";
            }
            current_lines.push(line);
            continue;
        }

        if !in_fence {
            if let Some((level, heading_text)) = parse_atx_heading(trimmed) {
                if first_any_heading.is_none() {
                    first_any_heading = Some(heading_text.clone());
                }
                if level == 1 && first_h1.is_none() {
                    first_h1 = Some(heading_text.clone());
                }

                // Flush previous section if it has content or a heading
                let prev_body = current_lines.join("\n").trim().to_string();
                if !current_heading.is_empty() || !prev_body.is_empty() {
                    let end_line = if line_no > current_start_line {
                        line_no - 1
                    } else {
                        current_start_line
                    };
                    sections.push(ParsedSection {
                        section_index: sections.len(),
                        heading: if current_heading.is_empty() {
                            "Overview".to_string()
                        } else {
                            std::mem::take(&mut current_heading)
                        },
                        heading_level: current_level,
                        start_line: current_start_line,
                        end_line,
                        body: prev_body,
                    });
                }

                current_heading = heading_text;
                current_level = level;
                current_start_line = line_no;
                current_lines.clear();
                continue;
            }
        }

        current_lines.push(line);
    }

    // Flush final section
    let final_body = current_lines.join("\n").trim().to_string();
    let total_lines = lines.len().max(1);
    if !current_heading.is_empty() || !final_body.is_empty() || sections.is_empty() {
        sections.push(ParsedSection {
            section_index: sections.len(),
            heading: if current_heading.is_empty() {
                first_h1
                    .clone()
                    .or_else(|| fm_title.clone())
                    .unwrap_or_else(|| fallback_title.to_string())
            } else {
                current_heading
            },
            heading_level: current_level,
            start_line: current_start_line.min(total_lines),
            end_line: total_lines,
            body: final_body,
        });
    }

    let resolved_title = fm_title
        .or(first_h1)
        .or(first_any_heading)
        .unwrap_or_else(|| fallback_title.to_string());

    ParsedMarkdown {
        title: resolved_title,
        frontmatter_json,
        frontmatter_categories,
        sections,
        content_hash,
    }
}

fn parse_atx_heading(trimmed: &str) -> Option<(u8, String)> {
    if !trimmed.starts_with('#') {
        return None;
    }
    let hashes = trimmed.chars().take_while(|&c| c == '#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &trimmed[hashes..];
    if !rest.is_empty() && !rest.starts_with(' ') && !rest.starts_with('\t') {
        return None;
    }
    let heading_clean = rest
        .trim()
        .trim_end_matches(|c| c == '#' || c == ' ')
        .trim()
        .to_string();
    if heading_clean.is_empty() {
        return None;
    }
    Some((hashes as u8, heading_clean))
}

fn extract_frontmatter(lines: &[&str]) -> (Value, Vec<String>, Option<String>, usize) {
    if lines.is_empty() || lines[0].trim() != "---" {
        return (json!({}), Vec::new(), None, 0);
    }

    let mut end_idx = None;
    for (i, &line) in lines.iter().enumerate().skip(1).take(150) {
        let t = line.trim();
        if t == "---" || t == "..." {
            end_idx = Some(i);
            break;
        }
    }

    let Some(end) = end_idx else {
        return (json!({}), Vec::new(), None, 0);
    };

    let yaml_str = lines[1..end].join("\n");
    let yaml_val: Value = match serde_yaml::from_str(&yaml_str) {
        Ok(v) => v,
        Err(_) => return (json!({}), Vec::new(), None, end + 1),
    };

    let mut categories_set = BTreeSet::new();
    let mut title = None;

    if let Some(obj) = yaml_val.as_object() {
        if let Some(t) = obj.get("title").and_then(|v| v.as_str()) {
            let trimmed = t.trim();
            if !trimmed.is_empty() {
                title = Some(trimmed.to_string());
            }
        }
        for key in ["category", "categories", "tags", "tag"] {
            if let Some(val) = obj.get(key) {
                collect_string_items(val, &mut categories_set);
            }
        }
    }

    (
        yaml_val,
        categories_set.into_iter().collect(),
        title,
        end + 1,
    )
}

fn collect_string_items(val: &Value, out: &mut BTreeSet<String>) {
    match val {
        Value::String(s) => {
            for part in s.split(',') {
                let cleaned = part.trim();
                if !cleaned.is_empty() {
                    out.insert(cleaned.to_string());
                }
            }
        }
        Value::Array(arr) => {
            for item in arr {
                if let Some(s) = item.as_str() {
                    let cleaned = s.trim();
                    if !cleaned.is_empty() {
                        out.insert(cleaned.to_string());
                    }
                }
            }
        }
        _ => {}
    }
}
