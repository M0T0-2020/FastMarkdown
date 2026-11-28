# Workspace update

- Document tabs display filenames and full paths on hover. Arrow keys switch tabs; Alt+Arrow keys reorder. Active tabs scroll into view.
- Drag a tab out of the strip to detach. Dropping over another FastMarkdown window's upper area requests a transfer. The tab context menu and “タブの移動…” allow explicit destination selection.
- Child windows omit workspace navigation. The main window retains folders/search/settings.
- Transfers keep drafts in memory and acknowledge receipt before removing the source. Duplicate notes and read failures retain the source tab; a 20-second timeout reports unsuccessful receipt.
- “メタデータ一覧” displays indexed YAML frontmatter for the currently loaded folder/tag note list. Column buttons sort dates/numbers/text; missing values stay last. Search, column selection, and 50-row pages are available. Index refresh incorporates external edits.

Validation: TypeScript and Tauri release build; 6 JavaScript unit tests; 5 md-core tests; browser workspace, child window, and transfer regression harnesses passed. Native drag verification was blocked by the computer-use tool reporting no available windows; multi-monitor drop geometry remains unverified on hardware.
