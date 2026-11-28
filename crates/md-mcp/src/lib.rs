use md_core::{
    models::{ListNotesFilter, SearchQuery},
    AppCore,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: Option<String>,
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Value>,
}

pub fn run_stdio_server(core: &AppCore) -> io::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = stdin.lock();
    let mut writer = stdout.lock();

    let mut line = String::new();
    loop {
        line.clear();
        let bytes_read = reader.read_line(&mut line)?;
        if bytes_read == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // Handle optional Content-Length header if a client uses HTTP-style framing
        if trimmed.to_ascii_lowercase().starts_with("content-length:") {
            let len_str = trimmed.split(':').nth(1).unwrap_or("0").trim();
            let content_len: usize = len_str.parse().unwrap_or(0);
            // Consume empty header separator line
            let mut sep = String::new();
            let _ = reader.read_line(&mut sep);
            if content_len > 0 {
                let mut buf = vec![0u8; content_len];
                use std::io::Read;
                if reader.read_exact(&mut buf).is_ok() {
                    if let Ok(body_str) = std::str::from_utf8(&buf) {
                        if let Some(resp) = handle_jsonrpc_line(core, body_str) {
                            let serialized = serde_json::to_string(&resp).unwrap_or_default();
                            writeln!(writer, "{serialized}")?;
                            writer.flush()?;
                        }
                    }
                }
            }
            continue;
        }

        if let Some(resp) = handle_jsonrpc_line(core, trimmed) {
            let serialized = serde_json::to_string(&resp).unwrap_or_default();
            writeln!(writer, "{serialized}")?;
            writer.flush()?;
        }
    }

    Ok(())
}

pub fn handle_jsonrpc_line(core: &AppCore, raw_json: &str) -> Option<JsonRpcResponse> {
    let req: JsonRpcRequest = match serde_json::from_str(raw_json) {
        Ok(r) => r,
        Err(e) => {
            return Some(JsonRpcResponse {
                jsonrpc: "2.0",
                id: Value::Null,
                result: None,
                error: Some(json!({
                    "code": -32700,
                    "message": format!("Parse error: {e}")
                })),
            });
        }
    };

    // Notifications have no `id` and expect no response
    let id = req.id.clone()?;

    let response = match req.method.as_str() {
        "initialize" => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {
                    "tools": {
                        "listChanged": false
                    },
                    "resources": {
                        "subscribe": false,
                        "listChanged": false
                    }
                },
                "serverInfo": {
                    "name": "fastmarkdown-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                }
            })),
            error: None,
        },
        "ping" => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(json!({})),
            error: None,
        },
        "tools/list" => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(json!({
                "tools": mcp_tool_definitions()
            })),
            error: None,
        },
        "tools/call" => {
            let tool_name = req
                .params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match dispatch_tool_call(core, tool_name, &args) {
                Ok(payload) => {
                    let pretty =
                        serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_string());
                    JsonRpcResponse {
                        jsonrpc: "2.0",
                        id,
                        result: Some(json!({
                            "content": [
                                {
                                    "type": "text",
                                    "text": pretty
                                }
                            ],
                            "structuredContent": payload,
                            "isError": false
                        })),
                        error: None,
                    }
                }
                Err(err_msg) => JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": err_msg
                            }
                        ],
                        "isError": true
                    })),
                    error: None,
                },
            }
        }
        "resources/list" => {
            let notes = core
                .list_notes(&ListNotesFilter {
                    limit: Some(100),
                    mcp_only: true,
                    ..Default::default()
                })
                .unwrap_or_default();
            let resources: Vec<Value> = notes
                .into_iter()
                .map(|n| {
                    json!({
                        "uri": format!("mdnotes://note/{}", n.id),
                        "name": n.title,
                        "description": format!("{}/{}", n.root_name, n.relative_path),
                        "mimeType": "text/markdown"
                    })
                })
                .collect();
            JsonRpcResponse {
                jsonrpc: "2.0",
                id,
                result: Some(json!({ "resources": resources })),
                error: None,
            }
        }
        "resources/read" => {
            let uri = req
                .params
                .get("uri")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let note_id = uri.strip_prefix("mdnotes://note/").unwrap_or(uri);
            match core.read_note(note_id, None, Some(50_000), true) {
                Ok(detail) => JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: Some(json!({
                        "contents": [
                            {
                                "uri": uri,
                                "mimeType": "text/markdown",
                                "text": detail.content
                            }
                        ]
                    })),
                    error: None,
                },
                Err(e) => JsonRpcResponse {
                    jsonrpc: "2.0",
                    id,
                    result: None,
                    error: Some(json!({
                        "code": -32002,
                        "message": e.to_string()
                    })),
                },
            }
        }
        other => JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(json!({
                "code": -32601,
                "message": format!("Method not found: {other}")
            })),
        },
    };

    Some(response)
}

pub fn dispatch_tool_call(core: &AppCore, tool_name: &str, args: &Value) -> Result<Value, String> {
    match tool_name {
        "search_notes" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let root_ids = args.get("root_ids").and_then(|v| v.as_array()).map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            });
            let category_ids = args
                .get("category_ids")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                });
            let category = args
                .get("category")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let path_prefix = args
                .get("path_prefix")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .map(|n| (n as usize).clamp(1, 100))
                .or(Some(20));

            let res = core
                .search_notes(&SearchQuery {
                    query,
                    root_ids,
                    category_ids,
                    category,
                    path_prefix,
                    updated_after: None,
                    limit,
                    mcp_only: true,
                })
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "read_note" => {
            let note_id = args
                .get("note_id")
                .or_else(|| args.get("id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter: note_id".to_string())?;
            let section_id = args.get("section_id").and_then(|v| v.as_str());
            let max_chars = args
                .get("max_chars")
                .and_then(|v| v.as_u64())
                .map(|n| (n as usize).clamp(100, 200_000))
                .or(Some(30_000));

            let detail = core
                .read_note(note_id, section_id, max_chars, true)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(detail).map_err(|e| e.to_string())
        }
        "list_categories" => {
            let root_id = args.get("root_id").and_then(|v| v.as_str());
            let cats = core
                .list_categories(root_id, true)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "categories": cats }))
        }
        "list_notes" => {
            let root_id = args
                .get("root_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let category_id = args
                .get("category_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let category = args
                .get("category")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let sort = args
                .get("sort")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .map(|n| (n as usize).clamp(1, 200))
                .or(Some(50));

            let notes = core
                .list_notes(&ListNotesFilter {
                    root_id,
                    category_id,
                    category,
                    path_prefix: None,
                    offset: 0,
                    sort,
                    limit,
                    mcp_only: true,
                })
                .map_err(|e| e.to_string())?;
            Ok(json!({ "notes": notes }))
        }
        "get_note_metadata" => {
            let note_id = args
                .get("note_id")
                .or_else(|| args.get("id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter: note_id".to_string())?;
            let meta = core
                .get_note_metadata(note_id, true)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(meta).map_err(|e| e.to_string())
        }
        "get_related_notes" => {
            let note_id = args
                .get("note_id")
                .or_else(|| args.get("id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter: note_id".to_string())?;
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .map(|n| (n as usize).clamp(1, 50))
                .unwrap_or(10);
            let related = core
                .get_related_notes(note_id, limit, true)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "related_notes": related }))
        }
        "sync_index" => {
            let root_id = args.get("root_id").and_then(|v| v.as_str());
            let report = if let Some(rid) = root_id.filter(|s| !s.trim().is_empty()) {
                core.sync_root(rid).map_err(|e| e.to_string())?
            } else {
                core.sync_all_roots().map_err(|e| e.to_string())?
            };
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "open_note" => {
            let note_id = args
                .get("note_id")
                .or_else(|| args.get("id"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter: note_id".to_string())?;
            let line = args
                .get("line")
                .and_then(|v| v.as_u64())
                .map(|n| n as usize);
            let req = core
                .request_open_note(note_id, line)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(req).map_err(|e| e.to_string())
        }
        other => Err(format!("Unknown MCP tool: {other}")),
    }
}

pub fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "search_notes",
            "description": "Search across all registered Markdown folders by full-text query (Japanese/English FTS5 trigram + short query fallback), category, or root folder. Returns section-level matches with heading, line number, snippet, score, and file path.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Search keywords (supports Japanese and English partial match)"
                    },
                    "root_ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional list of root folder IDs to filter by"
                    },
                    "category_ids": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional list of category IDs to filter by"
                    },
                    "category": {
                        "type": "string",
                        "description": "Optional category or tag name to filter by (e.g. 'TTS', 'speech_synthesis')"
                    },
                    "path_prefix": {
                        "type": "string",
                        "description": "Optional relative path prefix filter"
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum number of results to return (default 20, max 100)"
                    }
                },
                "required": ["query"]
            }
        },
        {
            "name": "read_note",
            "description": "Read the Markdown body of a note (or a specific section) along with its frontmatter and section headings.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "note_id": {
                        "type": "string",
                        "description": "Unique ID of the note to read"
                    },
                    "section_id": {
                        "type": "string",
                        "description": "Optional section ID to read only a specific heading section"
                    },
                    "max_chars": {
                        "type": "integer",
                        "description": "Maximum characters to return (default 30000)"
                    }
                },
                "required": ["note_id"]
            }
        },
        {
            "name": "list_categories",
            "description": "List all categories (folder-derived, YAML frontmatter tags/categories, and virtual categories) with note counts.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "root_id": {
                        "type": "string",
                        "description": "Optional root folder ID to filter categories"
                    }
                }
            }
        },
        {
            "name": "list_notes",
            "description": "List Markdown notes with metadata filtered by root folder or category.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "root_id": { "type": "string" },
                    "category_id": { "type": "string" },
                    "category": { "type": "string" },
                    "sort": {
                        "type": "string",
                        "enum": ["mtime", "title", "path"]
                    },
                    "limit": { "type": "integer" }
                }
            }
        },
        {
            "name": "get_note_metadata",
            "description": "Retrieve metadata for a note including file path, mtime, SHA-256 hash, categories, frontmatter, and section outline.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "note_id": { "type": "string" }
                },
                "required": ["note_id"]
            }
        },
        {
            "name": "get_related_notes",
            "description": "Find notes related to the given note based on shared categories, tags, and folder proximity.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "note_id": { "type": "string" },
                    "limit": { "type": "integer" }
                },
                "required": ["note_id"]
            }
        },
        {
            "name": "sync_index",
            "description": "Rescan registered Markdown folders and synchronize the SQLite search index with any external disk changes.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "root_id": {
                        "type": "string",
                        "description": "Optional specific root ID to sync (omit to sync all enabled roots)"
                    }
                }
            }
        },
        {
            "name": "open_note",
            "description": "Request the FastMarkdown desktop application to open a specific note tab and optionally scroll to a line number.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "note_id": { "type": "string" },
                    "line": { "type": "integer" }
                },
                "required": ["note_id"]
            }
        }
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use md_core::models::{CreateRootInput, UpdateRootInput};
    use tempfile::TempDir;

    #[test]
    fn test_mcp_protocol_and_security_boundaries() {
        let tmp = TempDir::new().unwrap();
        let db_path = tmp.path().join("mcp.sqlite3");
        let public_dir = tmp.path().join("public_notes");
        let private_dir = tmp.path().join("private_notes");
        std::fs::create_dir_all(&public_dir).unwrap();
        std::fs::create_dir_all(&private_dir).unwrap();

        std::fs::write(
            public_dir.join("flow.md"),
            "---\ntitle: Flow Matching Public\ncategory: TTS\n---\n# Flow Matching\nConditional Flow Matching ODE.",
        )
        .unwrap();
        std::fs::write(
            private_dir.join("secret.md"),
            "# Private Note\nConfidential content.",
        )
        .unwrap();

        let core = AppCore::new(db_path).unwrap();
        let (_pub_root, _) = core
            .add_root(CreateRootInput {
                path: public_dir.to_string_lossy().to_string(),
                display_name: Some("Public".to_string()),
                read_only: Some(true),
                mcp_exposed: Some(true),
                exclude_globs: None,
            })
            .unwrap();
        let (priv_root, _) = core
            .add_root(CreateRootInput {
                path: private_dir.to_string_lossy().to_string(),
                display_name: Some("Private".to_string()),
                read_only: Some(true),
                mcp_exposed: Some(false),
                exclude_globs: None,
            })
            .unwrap();

        // 1. Test initialize
        let init_resp = handle_jsonrpc_line(
            &core,
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
        )
        .unwrap();
        assert!(init_resp.error.is_none());

        // 2. Test tools/list
        let list_resp = handle_jsonrpc_line(
            &core,
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}"#,
        )
        .unwrap();
        let tools = list_resp.result.unwrap()["tools"].as_array().unwrap().len();
        assert_eq!(tools, 8);

        // 3. Test search_notes only returns mcp_exposed=true notes
        let search_public = dispatch_tool_call(
            &core,
            "search_notes",
            &json!({ "query": "Flow Matching" }),
        )
        .unwrap();
        assert_eq!(
            search_public["results"].as_array().unwrap().len(),
            1
        );

        let search_private = dispatch_tool_call(
            &core,
            "search_notes",
            &json!({ "query": "Confidential" }),
        )
        .unwrap();
        assert_eq!(
            search_private["results"].as_array().unwrap().len(),
            0
        );

        // 4. Enabling mcp_exposed makes private root searchable
        core.update_root(UpdateRootInput {
            id: priv_root.id,
            display_name: None,
            enabled: None,
            read_only: None,
            mcp_exposed: Some(true),
            exclude_globs: None,
        })
        .unwrap();
        let search_private_after = dispatch_tool_call(
            &core,
            "search_notes",
            &json!({ "query": "Confidential" }),
        )
        .unwrap();
        assert_eq!(
            search_private_after["results"].as_array().unwrap().len(),
            1
        );
    }
}
