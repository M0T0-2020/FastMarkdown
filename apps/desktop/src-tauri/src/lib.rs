use md_core::{
    error::ErrorPayload,
    models::*,
    watcher::{DbFileWatcher, RootWatcher},
    AppCore,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::collections::{HashMap, HashSet};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const DRAG_GHOST_LABEL: &str = "tab-drag-ghost";
static NEXT_MAIN_WINDOW_ID: AtomicU64 = AtomicU64::new(2);

fn is_main_window(label: &str) -> bool {
    label == "main" || label.starts_with("main-")
}

fn is_note_window(label: &str) -> bool {
    label.starts_with("note-")
}

fn is_workspace_window(label: &str) -> bool {
    is_main_window(label) || is_note_window(label)
}

fn workspace_window_display_title(label: &str, raw_title: &str) -> String {
    let trimmed = raw_title
        .trim_end_matches(" — Viewer & Knowledge Engine")
        .trim_end_matches(" — FastMarkdown")
        .trim();
    if !trimmed.is_empty() && trimmed != "FastMarkdown" {
        return trimmed.to_string();
    }
    if is_main_window(label) {
        "メインウィンドウ".to_string()
    } else {
        "ドキュメント".to_string()
    }
}

fn select_open_note_target_window(
    open_mains: &[String],
    window_roots: &HashMap<String, Option<String>>,
    last_focused: Option<&str>,
    note_root_id: Option<&str>,
) -> Option<String> {
    if open_mains.is_empty() {
        return None;
    }
    if let Some(target_rid) = note_root_id {
        let mut matching: Vec<&String> = open_mains
            .iter()
            .filter(|label| {
                window_roots
                    .get(label.as_str())
                    .and_then(|opt| opt.as_deref())
                    == Some(target_rid)
            })
            .collect();
        matching.sort();
        if let Some(focused) = last_focused {
            if matching.iter().any(|l| l.as_str() == focused) {
                return Some(focused.to_string());
            }
        }
        if let Some(first_match) = matching.first() {
            return Some((*first_match).clone());
        }
    }
    if let Some(focused) = last_focused {
        if open_mains.iter().any(|l| l == focused) {
            return Some(focused.to_string());
        }
    }
    if open_mains.iter().any(|l| l == "main") {
        return Some("main".to_string());
    }
    let mut sorted = open_mains.to_vec();
    sorted.sort();
    sorted.into_iter().next()
}

struct ActiveDragSession {
    source_label: String,
    stop: Arc<AtomicBool>,
}

pub struct AppState {
    pub core: AppCore,
    pub window_transfers: Mutex<HashMap<String, (String, Value)>>,
    pub window_roots: Mutex<HashMap<String, Option<String>>>,
    pub last_focused_main: Mutex<Option<String>>,
    closing_mains: Mutex<HashSet<String>>,
    pub watcher: Arc<RootWatcher>,
    _db_watcher: Option<DbFileWatcher>,
    active_drag: Mutex<Option<ActiveDragSession>>,
}

fn map_err(e: md_core::error::CoreError) -> ErrorPayload {
    e.to_payload()
}

fn refresh_watcher_roots(core: &AppCore, watcher: &RootWatcher) {
    if let Ok(roots) = core.list_roots() {
        let active_paths: Vec<PathBuf> = roots
            .into_iter()
            .filter(|r| r.enabled)
            .map(|r| PathBuf::from(r.canonical_path))
            .collect();
        let _ = watcher.update_roots(&active_paths);
    }
}

// Pass a validated URL as a single argument, never through a shell.
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("Only HTTP and HTTPS links can be opened".into());
    }
    #[cfg(target_os = "macos")]
    let mut command = { let mut c = std::process::Command::new("open"); c.arg("--"); c };
    #[cfg(target_os = "windows")]
    let mut command = { let mut c = std::process::Command::new("rundll32.exe"); c.arg("url.dll,FileProtocolHandler"); c };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = std::process::Command::new("xdg-open");
    let status = command.arg(parsed.as_str()).status().map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err("既定ブラウザを開けませんでした".into()) }
}

fn logical_cursor_position(app: &AppHandle) -> Option<(f64, f64)> {
    let cursor = app.cursor_position().ok()?;
    let primary_scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let logical = cursor.to_logical::<f64>(primary_scale);
    Some((logical.x, logical.y))
}

fn window_logical_rect(w: &tauri::WebviewWindow) -> Option<(f64, f64, f64, f64)> {
    let scale = w.scale_factor().ok()?;
    let pos = w.outer_position().ok()?.to_logical::<f64>(scale);
    let size = w.outer_size().ok()?.to_logical::<f64>(scale);
    Some((pos.x, pos.y, size.width, size.height))
}

fn point_in_rect(x: f64, y: f64, rect: (f64, f64, f64, f64)) -> bool {
    let (rx, ry, rw, rh) = rect;
    x >= rx && x <= rx + rw && y >= ry && y <= ry + rh
}

struct WorkspaceWindowSnapshot {
    source_rect: Option<(f64, f64, f64, f64)>,
    candidates: Vec<(String, String, (f64, f64, f64, f64), f64)>,
}

fn snapshot_workspace_windows(app: &AppHandle, source_label: &str) -> WorkspaceWindowSnapshot {
    let source_rect = app
        .get_webview_window(source_label)
        .and_then(|w| window_logical_rect(&w));

    let mut candidates = Vec::new();
    for w in app.webview_windows().values() {
        let label = w.label();
        if !is_workspace_window(label) || label == source_label {
            continue;
        }
        if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
            continue;
        }
        let Some(rect) = window_logical_rect(w) else {
            continue;
        };
        let area = rect.2 * rect.3;
        let raw_title = w.title().unwrap_or_default();
        let title = workspace_window_display_title(label, &raw_title);
        candidates.push((label.to_string(), title, rect, area));
    }
    WorkspaceWindowSnapshot {
        source_rect,
        candidates,
    }
}

fn hit_test_snapshot(snapshot: &WorkspaceWindowSnapshot, x: f64, y: f64) -> Option<(String, String)> {
    // Only merge into another window once the cursor actually leaves the source window's frame.
    if let Some(src_rect) = snapshot.source_rect {
        if point_in_rect(x, y, src_rect) {
            return None;
        }
    }
    let mut best: Option<(&str, &str, f64)> = None;
    for (label, title, rect, area) in &snapshot.candidates {
        if point_in_rect(x, y, *rect) {
            if best.is_none_or(|(_, _, best_area)| *area < best_area) {
                best = Some((label.as_str(), title.as_str(), *area));
            }
        }
    }
    best.map(|(label, title, _)| (label.to_string(), title.to_string()))
}

fn find_target_window_at_logical_point(
    app: &AppHandle,
    source_label: &str,
    x: f64,
    y: f64,
) -> Option<(String, String)> {
    let snapshot = snapshot_workspace_windows(app, source_label);
    hit_test_snapshot(&snapshot, x, y)
}

fn ensure_drag_ghost_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(existing) = app.get_webview_window(DRAG_GHOST_LABEL) {
        let _ = existing.set_focusable(false);
        let _ = existing.set_ignore_cursor_events(true);
        return Some(existing);
    }

    let ghost = tauri::WebviewWindowBuilder::new(
        app,
        DRAG_GHOST_LABEL,
        tauri::WebviewUrl::App("index.html?dragGhost=1".into()),
    )
    .title("")
    .inner_size(320.0, 84.0)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(false)
    .always_on_top(true)
    .focusable(false)
    .focused(false)
    .skip_taskbar(true)
    .visible(false)
    .build()
    .ok()?;

    let _ = ghost.set_ignore_cursor_events(true);
    Some(ghost)
}

fn clear_all_drop_previews(app: &AppHandle, source_label: &str) {
    for destination in app
        .webview_windows()
        .values()
        .filter(|w| is_workspace_window(w.label()) && w.label() != source_label)
    {
        let _ = app.emit_to(destination.label(), "tab-drop-preview", Value::Null);
    }
}

fn stop_active_drag_session(app: &AppHandle, state: &AppState, expected_source: Option<&str>) {
    let mut guard = match state.active_drag.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    if let Some(session) = guard.as_ref() {
        if expected_source.is_some_and(|src| session.source_label != src) {
            return;
        }
    }
    if let Some(session) = guard.take() {
        session.stop.store(true, Ordering::Relaxed);
        clear_all_drop_previews(app, &session.source_label);
    }
    if let Some(ghost) = app.get_webview_window(DRAG_GHOST_LABEL) {
        let _ = ghost.hide();
    }
}

// Transfers stay in memory; unsaved document content is never written to UI settings.
#[tauri::command]
async fn open_note_window(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    label: String,
    tab: Value,
) -> Result<(), String> {
    if !label.starts_with("note-") || !label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid window label".into());
    }
    let note_id = tab.get("noteId").and_then(Value::as_str).ok_or("Missing noteId")?;
    let note = state.core.get_note_summary(note_id, false).map_err(|e| e.to_string())?;
    state.window_transfers.lock().map_err(|e| e.to_string())?
        .insert(label.clone(), (window.label().to_string(), tab));
    let mut builder = tauri::WebviewWindowBuilder::new(
        &app, &label, tauri::WebviewUrl::App(format!("index.html?noteWindow={label}").into())
    )
    .title(format!("{} — FastMarkdown", note.title))
    .inner_size(1100.0, 800.0)
    .min_inner_size(960.0, 620.0);

    if let Some((cx, cy)) = logical_cursor_position(&app) {
        builder = builder.position((cx - 120.0).max(0.0), (cy - 24.0).max(28.0));
    }

    let result = builder.build();
    if let Err(error) = result {
        state.window_transfers.lock().map_err(|e| e.to_string())?.remove(&label);
        return Err(error.to_string());
    }
    // Pre-warm the cross-window drag ghost once a second window exists.
    let _ = ensure_drag_ghost_window(&app);
    Ok(())
}

#[tauri::command]
fn get_window_transfer(window: tauri::WebviewWindow, state: State<'_, AppState>) -> Result<Option<Value>, String> {
    Ok(state.window_transfers.lock().map_err(|e| e.to_string())?
        .get(window.label()).map(|(_, tab)| tab.clone()))
}

#[tauri::command]
fn complete_window_transfer(app: AppHandle, window: tauri::WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    let mut transfers = state.window_transfers.lock().map_err(|e| e.to_string())?;
    if let Some((source, _)) = transfers.get(window.label()) {
        app.emit_to(source, "note-window-ready", window.label()).map_err(|e| e.to_string())?;
    }
    transfers.remove(window.label());
    let _ = window.set_focus();
    Ok(())
}

async fn run_blocking<T, F>(f: F) -> Result<T, ErrorPayload>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, md_core::error::CoreError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| ErrorPayload {
            code: "INTERNAL_ERROR".to_string(),
            message: format!("Background task error: {e}"),
            conflict: None,
        })?
        .map_err(map_err)
}

#[tauri::command]
async fn open_main_window(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    root_id: Option<String>,
    choose_folder: Option<bool>,
) -> Result<String, String> {
    let cleaned_root_id = root_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let title = if let Some(rid) = cleaned_root_id.as_deref() {
        let root = state.core.get_root(rid).map_err(|e| e.to_string())?;
        format!("{} — FastMarkdown", root.display_name)
    } else {
        "新しいウィンドウ — FastMarkdown".to_string()
    };

    let label = loop {
        let id = NEXT_MAIN_WINDOW_ID.fetch_add(1, Ordering::Relaxed);
        let candidate = format!("main-{id}");
        if app.get_webview_window(&candidate).is_none() {
            break candidate;
        }
    };

    let url = if let Some(rid) = cleaned_root_id.as_deref() {
        format!("index.html?workspaceWindow={label}&rootId={rid}")
    } else if choose_folder.unwrap_or(true) {
        format!("index.html?workspaceWindow={label}&chooseFolder=1")
    } else {
        format!("index.html?workspaceWindow={label}")
    };

    let mut builder =
        tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(url.into()))
            .title(title)
            .inner_size(1440.0, 900.0)
            .min_inner_size(960.0, 620.0)
            .resizable(true);

    if let Some((wx, wy, _, _)) = window_logical_rect(&window) {
        builder = builder.position(wx + 28.0, wy + 28.0);
    }

    builder.build().map_err(|error| error.to_string())?;

    if let Ok(mut last_focused) = state.last_focused_main.lock() {
        *last_focused = Some(label.clone());
    }

    let _ = ensure_drag_ghost_window(&app);
    Ok(label)
}

#[tauri::command]
fn set_window_root(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    root_id: Option<String>,
    title: Option<String>,
    ready: Option<bool>,
) -> Result<(), String> {
    if !is_main_window(window.label()) {
        return Ok(());
    }
    let cleaned_root_id = root_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Ok(mut roots_map) = state.window_roots.lock() {
        if ready == Some(true) || roots_map.contains_key(window.label()) {
            roots_map.insert(window.label().to_string(), cleaned_root_id);
        }
    }
    if let Some(next_title) = title.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()) {
        let _ = window.set_title(&next_title);
    }
    if ready == Some(true) {
        dispatch_pending_open_note(&app, &state.core);
    }
    Ok(())
}

#[tauri::command]
fn count_main_windows(app: AppHandle) -> usize {
    app.webview_windows()
        .values()
        .filter(|w| is_main_window(w.label()))
        .count()
}

#[tauri::command]
async fn toggle_bookmark(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    only_if_uninitialized: Option<bool>,
) -> Result<Vec<String>, ErrorPayload> {
    let core = state.core.clone();
    let updated = run_blocking(move || core.update_bookmarks(&note_id, only_if_uninitialized.unwrap_or(false))).await?;
    let _ = app.emit("bookmarks-updated", &updated);
    Ok(updated)
}

#[tauri::command]
async fn list_metadata(
    state: State<'_, AppState>,
    root_id: Option<String>,
) -> Result<Vec<Value>, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.list_metadata_for_root(root_id.as_deref())).await
}

// Called by a main window only after checking drafts; destroys note-* children only if this is the last main window.
#[tauri::command]
fn close_workspace_windows(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    checked_children: Vec<String>,
) -> Result<(), String> {
    if !is_main_window(window.label()) {
        return Err("Only a main window can close the workspace".into());
    }
    let mut closing = state.closing_mains.lock().map_err(|e| e.to_string())?;
    let windows = app.webview_windows();
    let last_main = !windows.keys().any(|label| {
        label != window.label() && is_main_window(label) && !closing.contains(label)
    });
    if last_main && windows.keys().any(|label| is_note_window(label) && !checked_children.contains(label)) {
        return Err("ウィンドウの構成が変わりました。未保存の変更を確認するため、もう一度閉じてください。".into());
    }
    closing.insert(window.label().to_string());
    drop(closing);

    let result = (|| {
        if last_main {
            for child in windows.values().filter(|w| is_note_window(w.label()) || w.label() == DRAG_GHOST_LABEL) {
                child.destroy()?;
            }
        }
        window.destroy()
    })();
    if result.is_err() {
        state.closing_mains.lock().map_err(|e| e.to_string())?.remove(window.label());
    }
    result.map_err(|e| e.to_string())
}

#[tauri::command]
fn list_note_windows(app: AppHandle, window: tauri::WebviewWindow) -> Vec<Value> {
    app.webview_windows()
        .values()
        .filter(|w| is_workspace_window(w.label()) && w.label() != window.label())
        .map(|w| json!({"label": w.label(), "title": w.title().unwrap_or_default()}))
        .collect()
}

#[tauri::command]
fn window_at_point(app: AppHandle, window: tauri::WebviewWindow, x: f64, y: f64) -> Option<String> {
    let (cx, cy) = logical_cursor_position(&app).unwrap_or((x, y));
    find_target_window_at_logical_point(&app, window.label(), cx, cy).map(|(label, _)| label)
}

#[tauri::command]
fn preview_tab_drop(
    app: AppHandle,
    window: tauri::WebviewWindow,
    x: Option<f64>,
    y: Option<f64>,
    title: String,
) -> Option<String> {
    let target = x.zip(y).and_then(|(fx, fy)| {
        let (cx, cy) = logical_cursor_position(&app).unwrap_or((fx, fy));
        find_target_window_at_logical_point(&app, window.label(), cx, cy).map(|(l, _)| l)
    });
    for destination in app
        .webview_windows()
        .values()
        .filter(|w| is_workspace_window(w.label()) && w.label() != window.label())
    {
        let payload = if target.as_deref() == Some(destination.label()) {
            json!({"title": title})
        } else {
            Value::Null
        };
        let _ = app.emit_to(destination.label(), "tab-drop-preview", payload);
    }
    target
}

#[tauri::command]
fn start_tab_drag_ghost(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    title: String,
    theme: String,
) -> bool {
    stop_active_drag_session(&app, &state, None);

    let Some(ghost) = ensure_drag_ghost_window(&app) else {
        return false;
    };

    let source_label = window.label().to_string();
    let stop = Arc::new(AtomicBool::new(false));
    if let Ok(mut guard) = state.active_drag.lock() {
        *guard = Some(ActiveDragSession {
            source_label: source_label.clone(),
            stop: Arc::clone(&stop),
        });
    }

    if let Some((cx, cy)) = logical_cursor_position(&app) {
        let _ = ghost.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(
            cx + 14.0,
            cy + 16.0,
        )));
    }
    let _ = ghost.set_focusable(false);
    let _ = ghost.set_ignore_cursor_events(true);
    let _ = ghost.show();

    let app_handle = app.clone();
    thread::spawn(move || {
        let mut last_pos: Option<(i32, i32)> = None;
        let mut last_target: Option<Option<(String, String)>> = None;
        let mut last_keepalive = Instant::now();
        let mut snapshot = snapshot_workspace_windows(&app_handle, &source_label);
        let mut last_snapshot_at = Instant::now();

        while !stop.load(Ordering::Relaxed) {
            if let Some((cx, cy)) = logical_cursor_position(&app_handle) {
                let rounded = (cx.round() as i32, cy.round() as i32);
                let moved = last_pos != Some(rounded);
                if moved {
                    if let Some(g) = app_handle.get_webview_window(DRAG_GHOST_LABEL) {
                        let _ = g.set_position(tauri::Position::Logical(
                            tauri::LogicalPosition::new(cx + 14.0, cy + 16.0),
                        ));
                    }
                    last_pos = Some(rounded);
                }

                if moved || last_target.is_none() {
                    if last_snapshot_at.elapsed() >= Duration::from_millis(300) {
                        snapshot = snapshot_workspace_windows(&app_handle, &source_label);
                        last_snapshot_at = Instant::now();
                    }
                    let target = hit_test_snapshot(&snapshot, cx, cy);
                    let target_changed = last_target.as_ref() != Some(&target);
                    let needs_keepalive =
                        target.is_some() && last_keepalive.elapsed() >= Duration::from_millis(450);

                    if target_changed || needs_keepalive {
                        let target_label = target.as_ref().map(|(l, _)| l.as_str());
                        for (dest_label, _, _, _) in &snapshot.candidates {
                            let payload = if target_label == Some(dest_label.as_str()) {
                                json!({"title": title})
                            } else {
                                Value::Null
                            };
                            let _ = app_handle.emit_to(dest_label, "tab-drop-preview", payload);
                        }
                        let ghost_payload = json!({
                            "title": title,
                            "theme": theme,
                            "target": target.as_ref().map(|(l, _)| l),
                            "targetTitle": target.as_ref().map(|(_, t)| t),
                        });
                        let _ = app_handle.emit_to(DRAG_GHOST_LABEL, "drag-ghost-update", &ghost_payload);
                        if target_changed {
                            let _ = app_handle.emit_to(&source_label, "tab-drag-target", &ghost_payload);
                            last_target = Some(target);
                        }
                        last_keepalive = Instant::now();
                    }
                } else if let Some(Some((target_label, _))) = last_target.as_ref() {
                    if last_keepalive.elapsed() >= Duration::from_millis(450) {
                        let _ = app_handle.emit_to(
                            target_label,
                            "tab-drop-preview",
                            json!({"title": title}),
                        );
                        last_keepalive = Instant::now();
                    }
                }
            }
            thread::sleep(Duration::from_millis(16));
        }
    });

    true
}

#[tauri::command]
fn stop_tab_drag_ghost(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Option<String> {
    let final_target = logical_cursor_position(&app)
        .and_then(|(cx, cy)| find_target_window_at_logical_point(&app, window.label(), cx, cy))
        .map(|(label, _)| label);
    stop_active_drag_session(&app, &state, None);
    final_target
}

#[tauri::command]
fn move_current_window_to_cursor(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    if let Some((cx, cy)) = logical_cursor_position(&app) {
        window
            .set_position(tauri::Position::Logical(tauri::LogicalPosition::new(
                (cx - 120.0).max(0.0),
                (cy - 24.0).max(28.0),
            )))
            .map_err(|e| e.to_string())?;
    }
    let _ = window.set_focus();
    Ok(())
}

#[tauri::command]
fn transfer_note_window(app: AppHandle, window: tauri::WebviewWindow, state: State<'_, AppState>, label: String, tab: Value) -> Result<(), String> {
    if label == window.label() || app.get_webview_window(&label).is_none() { return Err("移動先のウィンドウがありません".into()); }
    let mut transfers = state.window_transfers.lock().map_err(|e| e.to_string())?;
    if transfers.contains_key(&label) { return Err("移動先は別のタブを受信中です。もう一度お試しください".into()); }
    transfers.insert(label.clone(), (window.label().to_string(), tab));
    if let Err(e) = app.emit_to(&label, "receive-note-tab", ()) {
        transfers.remove(&label);
        return Err(e.to_string());
    }
    Ok(())
}

#[tauri::command]
fn cancel_window_transfer(window: tauri::WebviewWindow, state: State<'_, AppState>, label: String) -> Result<(), String> {
    let mut transfers = state.window_transfers.lock().map_err(|e| e.to_string())?;
    if transfers.get(&label).is_some_and(|(source, _)| source == window.label()) { transfers.remove(&label); }
    Ok(())
}

#[tauri::command]
async fn list_roots(state: State<'_, AppState>) -> Result<Vec<RootFolder>, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.list_roots()).await
}

#[tauri::command]
async fn add_root(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    input: CreateRootInput,
) -> Result<(RootFolder, SyncReport), ErrorPayload> {
    let core = state.core.clone();
    let watcher = Arc::clone(&state.watcher);
    let res = run_blocking(move || {
        let res = core.add_root(input)?;
        refresh_watcher_roots(&core, &watcher);
        Ok(res)
    })
    .await?;
    let _ = app.emit(
        "roots-changed",
        json!({ "action": "added", "root_id": res.0.id, "source_window": window.label() }),
    );
    Ok(res)
}

#[tauri::command]
async fn add_sample_fixtures_root(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<(RootFolder, SyncReport), ErrorPayload> {
    // Locate workspace tests/fixtures if available
    let candidates = [
        PathBuf::from("../../tests/fixtures"),
        PathBuf::from("tests/fixtures"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures"),
    ];

    let found = candidates
        .into_iter()
        .find(|p| p.exists() && p.is_dir())
        .ok_or_else(|| {
            md_core::error::CoreError::NotFound(
                "Sample fixtures folder not found".to_string(),
            )
            .to_payload()
        })?;

    let core = state.core.clone();
    let watcher = Arc::clone(&state.watcher);
    let res = run_blocking(move || {
        let res = core.add_root(CreateRootInput {
            path: found.to_string_lossy().to_string(),
            display_name: Some("Sample Research Notes".to_string()),
            read_only: Some(false),
            mcp_exposed: Some(true),
            exclude_globs: None,
        })?;
        refresh_watcher_roots(&core, &watcher);
        Ok(res)
    })
    .await?;
    let _ = app.emit(
        "roots-changed",
        json!({ "action": "added", "root_id": res.0.id, "source_window": window.label() }),
    );
    Ok(res)
}

#[tauri::command]
async fn update_root(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpdateRootInput,
) -> Result<RootFolder, ErrorPayload> {
    let core = state.core.clone();
    let watcher = Arc::clone(&state.watcher);
    let updated = run_blocking(move || {
        let updated = core.update_root(input)?;
        refresh_watcher_roots(&core, &watcher);
        Ok(updated)
    })
    .await?;
    let _ = app.emit("root-settings-updated", &updated);
    Ok(updated)
}

#[tauri::command]
async fn remove_root(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    root_id: String,
) -> Result<(), ErrorPayload> {
    let core = state.core.clone();
    let watcher = Arc::clone(&state.watcher);
    let rid = root_id.clone();
    run_blocking(move || {
        core.remove_root(&rid)?;
        refresh_watcher_roots(&core, &watcher);
        Ok(())
    })
    .await?;
    let _ = app.emit(
        "roots-changed",
        json!({ "action": "removed", "root_id": root_id, "source_window": window.label() }),
    );
    Ok(())
}

#[tauri::command]
async fn sync_index(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    root_id: Option<String>,
) -> Result<SyncReport, ErrorPayload> {
    let core = state.core.clone();
    let affected_roots: Vec<_> = root_id.filter(|s| !s.trim().is_empty()).into_iter().collect();
    let target = affected_roots.first().cloned();
    let report = run_blocking(move || match target {
        Some(rid) => core.sync_root(&rid),
        None => core.sync_all_roots(),
    }).await?;
    if report.indexed_notes + report.updated_notes + report.removed_notes > 0 {
        let _ = app.emit("notes-updated", json!({
            "affected_root_ids": affected_roots,
            "source_window": window.label(),
            "report": report,
        }));
    }
    Ok(report)
}

#[tauri::command]
async fn list_notes(
    state: State<'_, AppState>,
    filter: ListNotesFilter,
) -> Result<Vec<NoteSummary>, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.list_notes(&filter)).await
}

#[tauri::command]
async fn search_notes(
    state: State<'_, AppState>,
    query: SearchQuery,
) -> Result<SearchResponse, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.search_notes(&query)).await
}

#[tauri::command]
async fn read_note(
    state: State<'_, AppState>,
    note_id: String,
    section_id: Option<String>,
    max_chars: Option<usize>,
) -> Result<NoteDetail, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.read_note(&note_id, section_id.as_deref(), max_chars, false)).await
}

#[tauri::command]
async fn get_note_metadata(
    state: State<'_, AppState>,
    note_id: String,
) -> Result<NoteMetadata, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.get_note_metadata(&note_id, false)).await
}

#[tauri::command]
async fn get_related_notes(
    state: State<'_, AppState>,
    note_id: String,
    limit: Option<usize>,
    same_root_only: Option<bool>,
) -> Result<Vec<NoteSummary>, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || {
        core.get_related_notes_scoped(
            &note_id,
            limit.unwrap_or(8),
            false,
            same_root_only.unwrap_or(true),
        )
    })
    .await
}

#[tauri::command]
async fn resolve_relative_asset(
    state: State<'_, AppState>,
    note_id: String,
    asset_rel_path: String,
) -> Result<String, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.resolve_relative_asset(&note_id, &asset_rel_path)).await
}

#[tauri::command]
async fn resolve_relative_note(
    state: State<'_, AppState>,
    note_id: String,
    note_rel_path: String,
) -> Result<String, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.resolve_relative_note(&note_id, &note_rel_path)).await
}

#[tauri::command]
async fn save_note(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    input: SaveNoteInput,
) -> Result<SaveResult, ErrorPayload> {
    let core = state.core.clone();
    let res = run_blocking(move || core.save_note(&input)).await?;
    let _ = app.emit(
        "notes-updated",
        json!({
            "changed_paths": [res.note.absolute_path],
            "affected_root_ids": [res.note.root_id],
            "source_window": window.label(),
            "report": Value::Null,
        }),
    );
    Ok(res)
}

#[tauri::command]
async fn save_note_as(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    input: SaveNoteAsInput,
) -> Result<SaveResult, ErrorPayload> {
    let core = state.core.clone();
    let res = run_blocking(move || core.save_note_as(&input)).await?;
    let _ = app.emit(
        "notes-updated",
        json!({
            "changed_paths": [res.note.absolute_path],
            "affected_root_ids": [res.note.root_id],
            "source_window": window.label(),
            "report": Value::Null,
        }),
    );
    Ok(res)
}

#[tauri::command]
async fn list_categories(
    state: State<'_, AppState>,
    root_id: Option<String>,
) -> Result<Vec<CategoryInfo>, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.list_categories(root_id.as_deref(), false)).await
}

#[tauri::command]
async fn add_virtual_category(
    state: State<'_, AppState>,
    note_id: String,
    category_name: String,
) -> Result<NoteSummary, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.add_virtual_category(&note_id, &category_name)).await
}

#[tauri::command]
async fn remove_virtual_category(
    state: State<'_, AppState>,
    note_id: String,
    category_id_or_name: String,
) -> Result<NoteSummary, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.remove_virtual_category(&note_id, &category_id_or_name)).await
}

#[tauri::command]
async fn export_virtual_categories(
    state: State<'_, AppState>,
) -> Result<VirtualCategoriesExport, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.export_virtual_categories()).await
}

#[tauri::command]
async fn import_virtual_categories(
    state: State<'_, AppState>,
    export: VirtualCategoriesExport,
) -> Result<usize, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.import_virtual_categories(&export)).await
}

#[tauri::command]
async fn get_ui_state(
    state: State<'_, AppState>,
    key: String,
) -> Result<Option<String>, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.get_setting(&key)).await
}

#[tauri::command]
async fn set_ui_state(
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<(), ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.set_setting(&key, &value)).await
}

#[tauri::command]
async fn list_annotations(
    state: State<'_, AppState>,
    filter: ListAnnotationsFilter,
) -> Result<Vec<NoteAnnotation>, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.list_annotations(&filter)).await
}

#[tauri::command]
async fn create_annotation(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateAnnotationInput,
) -> Result<NoteAnnotation, ErrorPayload> {
    let core = state.core.clone();
    let (created, root_id) = run_blocking(move || {
        let created = core.create_annotation(&input)?;
        let root_id = core.get_note_root_id(&created.note_id).ok().flatten();
        Ok((created, root_id))
    })
    .await?;
    let _ = app.emit(
        "annotations-updated",
        json!({ "note_id": created.note_id, "root_id": root_id }),
    );
    Ok(created)
}

#[tauri::command]
async fn update_annotation(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpdateAnnotationInput,
) -> Result<NoteAnnotation, ErrorPayload> {
    let core = state.core.clone();
    let (updated, root_id) = run_blocking(move || {
        let updated = core.update_annotation(&input)?;
        let root_id = core.get_note_root_id(&updated.note_id).ok().flatten();
        Ok((updated, root_id))
    })
    .await?;
    let _ = app.emit(
        "annotations-updated",
        json!({ "note_id": updated.note_id, "root_id": root_id }),
    );
    Ok(updated)
}

#[tauri::command]
async fn delete_annotation(
    app: AppHandle,
    state: State<'_, AppState>,
    annotation_id: String,
) -> Result<(), ErrorPayload> {
    let core = state.core.clone();
    let (note_id, root_id) = run_blocking(move || {
        let note_id = core.delete_annotation(&annotation_id)?;
        let root_id = core.get_note_root_id(&note_id).ok().flatten();
        Ok((note_id, root_id))
    })
    .await?;
    let _ = app.emit(
        "annotations-updated",
        json!({ "note_id": note_id, "root_id": root_id }),
    );
    Ok(())
}

#[tauri::command]
async fn list_reading_states(
    state: State<'_, AppState>,
    root_id: Option<String>,
) -> Result<Vec<NoteReadingState>, ErrorPayload> {
    let core = state.core.clone();
    run_blocking(move || core.list_reading_states(root_id.as_deref())).await
}

#[tauri::command]
async fn set_reading_state(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    status: String,
) -> Result<NoteReadingState, ErrorPayload> {
    let core = state.core.clone();
    let (updated, root_id) = run_blocking(move || {
        let updated = core.set_reading_state(&note_id, &status)?;
        let root_id = core.get_note_root_id(&updated.note_id).ok().flatten();
        Ok((updated, root_id))
    })
    .await?;
    let _ = app.emit(
        "reading-states-updated",
        json!({
            "note_id": updated.note_id,
            "status": updated.status,
            "updated_at": updated.updated_at,
            "root_id": root_id,
        }),
    );
    Ok(updated)
}

#[tauri::command]
fn get_system_info(state: State<'_, AppState>) -> Result<Value, ErrorPayload> {
    let db_path = state.core.db_path().to_string_lossy().to_string();
    let workspace_bin = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/release/mdnotes");
    let cli_path = if workspace_bin.exists() {
        std::fs::canonicalize(&workspace_bin)
            .unwrap_or(workspace_bin)
            .to_string_lossy()
            .to_string()
    } else {
        "mdnotes".to_string()
    };

    Ok(json!({
        "db_path": db_path,
        "cli_binary": cli_path,
        "mcp_config_snippet": {
            "mcpServers": {
                "mdnotes": {
                    "command": cli_path,
                    "args": ["mcp-stdio"]
                }
            }
        }
    }))
}

fn dispatch_pending_open_note(app: &AppHandle, core: &AppCore) {
    let Some(state) = app.try_state::<AppState>() else { return };
    // A native window can exist before its WebView has installed its event listener.
    let window_roots = state.window_roots.lock().map(|roots| roots.clone()).unwrap_or_default();
    if window_roots.is_empty() { return; }
    let Ok(Some(req)) = core.consume_open_note_request() else { return };
    let open_mains = window_roots.keys().cloned().collect::<Vec<_>>();
    let note_root_id = core.get_note_root_id(&req.note_id).ok().flatten();
    let last_focused = state.last_focused_main.lock().ok().and_then(|label| label.clone());

    if let Some(target_label) = select_open_note_target_window(
        &open_mains,
        &window_roots,
        last_focused.as_deref(),
        note_root_id.as_deref(),
    ) {
        if let Some(target_win) = app.get_webview_window(&target_label) {
            let _ = target_win.set_focus();
        }
        let _ = app.emit_to(&target_label, "external-open-note", req);
    }
}

fn setup_background_services(
    app: &AppHandle,
    core: AppCore,
) -> (Arc<RootWatcher>, Option<DbFileWatcher>) {
    let app_for_watcher = app.clone();
    let core_for_watcher = core.clone();

    let watcher = Arc::new(
        RootWatcher::new(move |changed_paths| {
            if let Ok((report, affected_root_ids)) =
                core_for_watcher.sync_changed_paths_with_roots(&changed_paths)
            {
                if report.indexed_notes > 0 || report.updated_notes > 0 || report.removed_notes > 0 {
                    let changed_strs: Vec<String> = changed_paths
                        .iter()
                        .map(|p| p.to_string_lossy().to_string())
                        .collect();
                    let _ = app_for_watcher.emit(
                        "notes-updated",
                        json!({
                            "changed_paths": changed_strs,
                            "affected_root_ids": affected_root_ids,
                            "report": report,
                        }),
                    );
                }
            }
        })
        .expect("Failed to initialize file watcher"),
    );

    refresh_watcher_roots(&core, &watcher);

    // Perform initial sync asynchronously so startup window opens immediately
    let app_for_init = app.clone();
    let core_for_init = core.clone();
    thread::spawn(move || {
        if let Ok(report) = core_for_init.sync_all_roots() {
            if report.indexed_notes > 0 || report.updated_notes > 0 || report.removed_notes > 0 {
                let _ = app_for_init.emit(
                    "notes-updated",
                    json!({
                        "changed_paths": Vec::<String>::new(),
                        "affected_root_ids": Vec::<String>::new(),
                        "report": report,
                    }),
                );
            }
        }
    });

    // Event-driven watcher for external CLI/MCP `open_note` requests (zero idle CPU wakeups)
    let app_for_open = app.clone();
    let core_for_open = core.clone();
    let db_watcher = DbFileWatcher::new(core.db_path(), move || {
        dispatch_pending_open_note(&app_for_open, &core_for_open);
    })
    .ok();

    (watcher, db_watcher)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let core = AppCore::with_default_db().expect("Failed to initialize FastMarkdown SQLite Core");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let handle = app.handle().clone();
            let (watcher, db_watcher) = setup_background_services(&handle, core.clone());
            app.manage(AppState {
                core,
                watcher,
                _db_watcher: db_watcher,
                window_transfers: Mutex::new(HashMap::new()),
                window_roots: Mutex::new(HashMap::new()),
                last_focused_main: Mutex::new(Some("main".to_string())),
                closing_mains: Mutex::default(),
                active_drag: Mutex::new(None),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::Destroyed => {
                    let app_handle = window.app_handle();
                    if let Some(state) = window.try_state::<AppState>() {
                        if let Ok(mut closing) = state.closing_mains.lock() {
                            closing.remove(window.label());
                        }
                        if let Ok(mut transfers) = state.window_transfers.lock() {
                            transfers.remove(window.label());
                        }
                        if let Ok(mut roots_map) = state.window_roots.lock() {
                            roots_map.remove(window.label());
                        }
                        if let Ok(mut last_focused) = state.last_focused_main.lock() {
                            if last_focused.as_deref() == Some(window.label()) {
                                *last_focused = app_handle
                                    .webview_windows()
                                    .values()
                                    .map(|w| w.label().to_string())
                                    .find(|l| l != window.label() && is_main_window(l));
                            }
                        }
                        stop_active_drag_session(app_handle, &state, Some(window.label()));
                    }
                    let has_workspace = app_handle
                        .webview_windows()
                        .values()
                        .any(|w| w.label() != window.label() && is_workspace_window(w.label()));
                    if !has_workspace {
                        if let Some(ghost) = app_handle.get_webview_window(DRAG_GHOST_LABEL) {
                            let _ = ghost.destroy();
                        }
                    }
                }
                tauri::WindowEvent::Focused(true) if is_main_window(window.label()) => {
                    if let Some(state) = window.try_state::<AppState>() {
                        if let Ok(mut last_focused) = state.last_focused_main.lock() {
                            *last_focused = Some(window.label().to_string());
                        }
                        let core = state.core.clone();
                        let app_handle = window.app_handle().clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            dispatch_pending_open_note(&app_handle, &core);
                        });
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_main_window,
            set_window_root,
            count_main_windows,
            toggle_bookmark,
            open_note_window,
            open_external_url,
            list_metadata,
            list_note_windows,
            close_workspace_windows,
            window_at_point,
            preview_tab_drop,
            start_tab_drag_ghost,
            stop_tab_drag_ghost,
            move_current_window_to_cursor,
            transfer_note_window,
            cancel_window_transfer,
            get_window_transfer,
            complete_window_transfer,
            list_roots,
            add_root,
            add_sample_fixtures_root,
            update_root,
            remove_root,
            sync_index,
            list_notes,
            search_notes,
            read_note,
            get_note_metadata,
            get_related_notes,
            resolve_relative_asset,
            resolve_relative_note,
            save_note,
            save_note_as,
            list_categories,
            add_virtual_category,
            remove_virtual_category,
            export_virtual_categories,
            import_virtual_categories,
            get_ui_state,
            set_ui_state,
            list_annotations,
            create_annotation,
            update_annotation,
            delete_annotation,
            list_reading_states,
            set_reading_state,
            get_system_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running FastMarkdown desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_label_classifiers_recognize_multi_main_and_note_windows() {
        assert!(is_main_window("main"));
        assert!(is_main_window("main-2"));
        assert!(!is_main_window("note-123"));
        assert!(!is_main_window("tab-drag-ghost"));

        assert!(is_note_window("note-abc"));
        assert!(!is_note_window("main-2"));

        assert!(is_workspace_window("main"));
        assert!(is_workspace_window("main-3"));
        assert!(is_workspace_window("note-xyz"));
        assert!(!is_workspace_window("tab-drag-ghost"));
    }

    #[test]
    fn workspace_window_display_title_strips_suffixes_and_handles_defaults() {
        assert_eq!(
            workspace_window_display_title("main", "FastMarkdown — Viewer & Knowledge Engine"),
            "メインウィンドウ"
        );
        assert_eq!(
            workspace_window_display_title("main-2", "論文2026下期 — FastMarkdown"),
            "論文2026下期"
        );
        assert_eq!(
            workspace_window_display_title("main-3", "FastMarkdown"),
            "メインウィンドウ"
        );
        assert_eq!(
            workspace_window_display_title("note-1", "DeepSeek Notes — FastMarkdown"),
            "DeepSeek Notes"
        );
        assert_eq!(
            workspace_window_display_title("note-1", ""),
            "ドキュメント"
        );
    }

    #[test]
    fn select_open_note_target_window_prefers_matching_root_then_focused_then_main() {
        let mut window_roots = HashMap::new();
        window_roots.insert("main".to_string(), Some("root-a".to_string()));
        window_roots.insert("main-2".to_string(), Some("root-b".to_string()));
        window_roots.insert("main-3".to_string(), Some("root-b".to_string()));
        let open_mains = vec![
            "main".to_string(),
            "main-2".to_string(),
            "main-3".to_string(),
        ];

        assert_eq!(
            select_open_note_target_window(
                &open_mains,
                &window_roots,
                Some("main"),
                Some("root-b")
            ),
            Some("main-2".to_string())
        );

        assert_eq!(
            select_open_note_target_window(
                &open_mains,
                &window_roots,
                Some("main-3"),
                Some("root-b")
            ),
            Some("main-3".to_string())
        );

        assert_eq!(
            select_open_note_target_window(
                &open_mains,
                &window_roots,
                Some("main-2"),
                Some("root-unopened")
            ),
            Some("main-2".to_string())
        );

        let without_main = vec!["main-2".to_string(), "main-3".to_string()];
        assert_eq!(
            select_open_note_target_window(
                &without_main,
                &window_roots,
                None,
                None
            ),
            Some("main-2".to_string())
        );
    }
}
