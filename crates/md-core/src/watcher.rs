use crate::error::{CoreError, CoreResult};
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

enum WatcherMsg {
    FsEvent(notify::Result<Event>),
    Stop,
}

pub struct RootWatcher {
    watcher: Arc<Mutex<RecommendedWatcher>>,
    watched_paths: Arc<Mutex<HashSet<PathBuf>>>,
    stop_tx: Sender<WatcherMsg>,
}

impl Drop for RootWatcher {
    fn drop(&mut self) {
        let _ = self.stop_tx.send(WatcherMsg::Stop);
    }
}

impl RootWatcher {
    pub fn new<F>(on_changed: F) -> CoreResult<Self>
    where
        F: Fn(Vec<PathBuf>) + Send + 'static,
    {
        let (msg_tx, msg_rx) = channel::<WatcherMsg>();
        let event_tx = msg_tx.clone();

        let watcher = RecommendedWatcher::new(
            move |res| {
                let _ = event_tx.send(WatcherMsg::FsEvent(res));
            },
            Config::default(),
        )
        .map_err(|e| CoreError::Watcher(e.to_string()))?;

        thread::spawn(move || {
            let debounce_duration = Duration::from_millis(350);
            let mut pending_paths: HashSet<PathBuf> = HashSet::new();
            let mut deadline: Option<Instant> = None;

            loop {
                let msg = match deadline {
                    // Block indefinitely when idle (zero CPU wakeups).
                    None => match msg_rx.recv() {
                        Ok(m) => Some(m),
                        Err(_) => break,
                    },
                    Some(dl) => {
                        let remaining = dl.saturating_duration_since(Instant::now());
                        if remaining.is_zero() {
                            None
                        } else {
                            match msg_rx.recv_timeout(remaining) {
                                Ok(m) => Some(m),
                                Err(RecvTimeoutError::Timeout) => None,
                                Err(RecvTimeoutError::Disconnected) => break,
                            }
                        }
                    }
                };

                match msg {
                    Some(WatcherMsg::Stop) => break,
                    Some(WatcherMsg::FsEvent(Ok(event))) => {
                        // Reading a changed file to hash it must not schedule another scan.
                        if matches!(event.kind, notify::EventKind::Access(kind)
                            if kind != notify::event::AccessKind::Close(notify::event::AccessMode::Write)) {
                            continue;
                        }
                        for p in event.paths {
                            if is_relevant_markdown_event_path(&p) {
                                pending_paths.insert(p);
                                deadline = Some(Instant::now() + debounce_duration);
                            }
                        }
                    }
                    Some(WatcherMsg::FsEvent(Err(_))) => {}
                    None => {
                        deadline = None;
                        if !pending_paths.is_empty() {
                            let batch: Vec<PathBuf> = pending_paths.drain().collect();
                            on_changed(batch);
                        }
                    }
                }
            }
        });

        Ok(Self {
            watcher: Arc::new(Mutex::new(watcher)),
            watched_paths: Arc::new(Mutex::new(HashSet::new())),
            stop_tx: msg_tx,
        })
    }

    pub fn update_roots(&self, root_paths: &[PathBuf]) -> CoreResult<()> {
        let mut watcher = self
            .watcher
            .lock()
            .map_err(|_| CoreError::Watcher("Mutex poisoned".to_string()))?;
        let mut watched = self
            .watched_paths
            .lock()
            .map_err(|_| CoreError::Watcher("Mutex poisoned".to_string()))?;

        let desired: HashSet<PathBuf> = root_paths
            .iter()
            .filter(|p| p.exists() && p.is_dir())
            .cloned()
            .collect();

        for old_path in watched.difference(&desired).cloned().collect::<Vec<_>>() {
            let _ = watcher.unwatch(&old_path);
            watched.remove(&old_path);
        }

        for new_path in desired.difference(&watched).cloned().collect::<Vec<_>>() {
            if watcher.watch(&new_path, RecursiveMode::Recursive).is_ok() {
                watched.insert(new_path);
            }
        }

        Ok(())
    }
}

/// Event-driven watcher for external SQLite DB/WAL writes (e.g. CLI/MCP `open_note` requests).
/// Blocks in the OS kernel with zero idle wakeups instead of polling SQLite on a timer.
pub struct DbFileWatcher {
    _watcher: RecommendedWatcher,
    stop_tx: Sender<WatcherMsg>,
}

impl Drop for DbFileWatcher {
    fn drop(&mut self) {
        let _ = self.stop_tx.send(WatcherMsg::Stop);
    }
}

impl DbFileWatcher {
    pub fn new<F>(db_path: &Path, on_db_touched: F) -> CoreResult<Self>
    where
        F: Fn() + Send + 'static,
    {
        let parent_dir = db_path
            .parent()
            .ok_or_else(|| CoreError::Watcher("Database path has no parent directory".to_string()))?
            .to_path_buf();
        let db_file_prefix = db_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        let (msg_tx, msg_rx) = channel::<WatcherMsg>();
        let event_tx = msg_tx.clone();

        let mut watcher = RecommendedWatcher::new(
            move |res| {
                let _ = event_tx.send(WatcherMsg::FsEvent(res));
            },
            Config::default(),
        )
        .map_err(|e| CoreError::Watcher(e.to_string()))?;

        watcher
            .watch(&parent_dir, RecursiveMode::NonRecursive)
            .map_err(|e| CoreError::Watcher(e.to_string()))?;

        thread::spawn(move || {
            let debounce_duration = Duration::from_millis(120);
            let mut dirty = false;
            let mut deadline: Option<Instant> = None;

            loop {
                let msg = match deadline {
                    None => match msg_rx.recv() {
                        Ok(m) => Some(m),
                        Err(_) => break,
                    },
                    Some(dl) => {
                        let remaining = dl.saturating_duration_since(Instant::now());
                        if remaining.is_zero() {
                            None
                        } else {
                            match msg_rx.recv_timeout(remaining) {
                                Ok(m) => Some(m),
                                Err(RecvTimeoutError::Timeout) => None,
                                Err(RecvTimeoutError::Disconnected) => break,
                            }
                        }
                    }
                };

                match msg {
                    Some(WatcherMsg::Stop) => break,
                    Some(WatcherMsg::FsEvent(Ok(event))) => {
                        let matches_db = event.paths.iter().any(|p| {
                            p.file_name()
                                .map(|n| n.to_string_lossy().starts_with(&db_file_prefix))
                                .unwrap_or(false)
                        });
                        if matches_db {
                            dirty = true;
                            deadline = Some(Instant::now() + debounce_duration);
                        }
                    }
                    Some(WatcherMsg::FsEvent(Err(_))) => {}
                    None => {
                        deadline = None;
                        if dirty {
                            dirty = false;
                            on_db_touched();
                        }
                    }
                }
            }
        });

        Ok(Self {
            _watcher: watcher,
            stop_tx: msg_tx,
        })
    }
}

fn is_relevant_markdown_event_path(path: &Path) -> bool {
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    if file_name.starts_with(".fastmarkdown-tmp-") || file_name.starts_with('.') {
        return false;
    }

    for comp in path.components() {
        let c = comp.as_os_str().to_string_lossy();
        if c == ".git" || c == "node_modules" || c == "target" || c == "dist" {
            return false;
        }
    }

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    ext == "md" || ext == "markdown"
}
