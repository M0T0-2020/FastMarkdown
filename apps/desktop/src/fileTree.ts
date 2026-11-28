import type { NoteSummary } from "./types";

export type FileLabelMode = "filename" | "title";
export type ExplorerSortBy = "name" | "mtime" | "title";

export interface TreeFolderNode {
  kind: "folder";
  name: string;
  path: string;
  depth: number;
  folders: Map<string, TreeFolderNode>;
  sortedFolders: TreeFolderNode[];
  files: TreeFileNode[];
  noteCount: number;
  latestMtime: number;
}

export interface TreeFileNode {
  kind: "file";
  name: string;
  path: string;
  depth: number;
  note: NoteSummary;
}

export interface FileTreeModel {
  rootFolders: TreeFolderNode[];
  rootFiles: TreeFileNode[];
  folderMap: Map<string, TreeFolderNode>;
  totalNotes: number;
}

export type VisibleTreeRow =
  | {
      kind: "folder";
      id: string;
      name: string;
      path: string;
      parentPath: string | null;
      depth: number;
      expanded: boolean;
      noteCount: number;
      latestMtime: number;
    }
  | {
      kind: "file";
      id: string;
      name: string;
      path: string;
      parentPath: string | null;
      depth: number;
      note: NoteSummary;
    };

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

function normalizePath(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

export function getFileNameFromPath(relativePath: string): string {
  const normalized = normalizePath(relativePath);
  const slashIdx = normalized.lastIndexOf("/");
  return slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
}

export function getAncestorDirPaths(relativePath: string): string[] {
  const normalized = normalizePath(relativePath);
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 1) return [];
  const ancestors: string[] = [];
  let current = "";
  for (let i = 0; i < parts.length - 1; i++) {
    current = current ? `${current}/${parts[i]}` : parts[i];
    ancestors.push(current);
  }
  return ancestors;
}

export function mapSortByToExplorerSort(sortBy: "path" | "mtime" | "title"): ExplorerSortBy {
  if (sortBy === "mtime") return "mtime";
  if (sortBy === "title") return "title";
  return "name";
}

function compareFolders(a: TreeFolderNode, b: TreeFolderNode, sortBy: ExplorerSortBy): number {
  if (sortBy === "mtime" && b.latestMtime !== a.latestMtime) {
    return b.latestMtime - a.latestMtime;
  }
  return naturalCollator.compare(a.name, b.name);
}

function compareFiles(a: TreeFileNode, b: TreeFileNode, sortBy: ExplorerSortBy): number {
  if (sortBy === "mtime" && b.note.mtime !== a.note.mtime) {
    return b.note.mtime - a.note.mtime;
  }
  if (sortBy === "title") {
    const cmp = naturalCollator.compare(a.note.title, b.note.title);
    if (cmp !== 0) return cmp;
  }
  return naturalCollator.compare(a.name, b.name);
}

function finalizeFolder(node: TreeFolderNode, sortBy: ExplorerSortBy): { count: number; latestMtime: number } {
  let count = node.files.length;
  let latestMtime = 0;
  for (const file of node.files) {
    if (file.note.mtime > latestMtime) {
      latestMtime = file.note.mtime;
    }
  }

  const children = Array.from(node.folders.values());
  for (const child of children) {
    const childStats = finalizeFolder(child, sortBy);
    count += childStats.count;
    if (childStats.latestMtime > latestMtime) {
      latestMtime = childStats.latestMtime;
    }
  }

  children.sort((a, b) => compareFolders(a, b, sortBy));
  node.files.sort((a, b) => compareFiles(a, b, sortBy));
  node.sortedFolders = children;
  node.noteCount = count;
  node.latestMtime = latestMtime;
  return { count, latestMtime };
}

export function buildFileTree(notes: NoteSummary[], sortBy: ExplorerSortBy): FileTreeModel {
  const topFolders = new Map<string, TreeFolderNode>();
  const rootFiles: TreeFileNode[] = [];
  const folderMap = new Map<string, TreeFolderNode>();

  for (const note of notes) {
    const normalized = normalizePath(note.relative_path);
    const segments = normalized.split("/").filter(Boolean);
    if (segments.length === 0) continue;

    if (segments.length === 1) {
      rootFiles.push({
        kind: "file",
        name: segments[0],
        path: normalized,
        depth: 0,
        note,
      });
      continue;
    }

    let currentFolders = topFolders;
    let currentPath = "";
    let parentFolder: TreeFolderNode | null = null;

    for (let i = 0; i < segments.length - 1; i++) {
      const segment = segments[i];
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      let folder = currentFolders.get(segment);
      if (!folder) {
        folder = {
          kind: "folder",
          name: segment,
          path: currentPath,
          depth: i,
          folders: new Map(),
          sortedFolders: [],
          files: [],
          noteCount: 0,
          latestMtime: 0,
        };
        currentFolders.set(segment, folder);
        folderMap.set(currentPath, folder);
      }
      parentFolder = folder;
      currentFolders = folder.folders;
    }

    if (parentFolder) {
      parentFolder.files.push({
        kind: "file",
        name: segments[segments.length - 1],
        path: normalized,
        depth: segments.length - 1,
        note,
      });
    }
  }

  const rootFolders = Array.from(topFolders.values());
  for (const folder of rootFolders) {
    finalizeFolder(folder, sortBy);
  }
  rootFolders.sort((a, b) => compareFolders(a, b, sortBy));
  rootFiles.sort((a, b) => compareFiles(a, b, sortBy));

  return {
    rootFolders,
    rootFiles,
    folderMap,
    totalNotes: notes.length,
  };
}

export function flattenVisibleTree(
  tree: FileTreeModel,
  expandedDirs: ReadonlySet<string>,
  forceExpandAll = false
): VisibleTreeRow[] {
  const rows: VisibleTreeRow[] = [];

  const visitFolder = (folder: TreeFolderNode, parentPath: string | null) => {
    const expanded = forceExpandAll || expandedDirs.has(folder.path);
    rows.push({
      kind: "folder",
      id: `folder:${folder.path}`,
      name: folder.name,
      path: folder.path,
      parentPath,
      depth: folder.depth,
      expanded,
      noteCount: folder.noteCount,
      latestMtime: folder.latestMtime,
    });
    if (!expanded) return;

    for (const childFolder of folder.sortedFolders) {
      visitFolder(childFolder, folder.path);
    }
    for (const file of folder.files) {
      rows.push({
        kind: "file",
        id: file.note.id,
        name: file.name,
        path: file.path,
        parentPath: folder.path,
        depth: file.depth,
        note: file.note,
      });
    }
  };

  for (const folder of tree.rootFolders) {
    visitFolder(folder, null);
  }
  for (const file of tree.rootFiles) {
    rows.push({
      kind: "file",
      id: file.note.id,
      name: file.name,
      path: file.path,
      parentPath: null,
      depth: 0,
      note: file.note,
    });
  }

  return rows;
}

export function collectAllFolderPaths(tree: FileTreeModel): string[] {
  return Array.from(tree.folderMap.keys());
}

export function collectSubtreeFolderPaths(tree: FileTreeModel, folderPath: string): string[] {
  const normalized = normalizePath(folderPath);
  const start = tree.folderMap.get(normalized);
  if (!start) return [];

  const out: string[] = [];
  const visit = (node: TreeFolderNode) => {
    out.push(node.path);
    for (const child of node.sortedFolders) {
      visit(child);
    }
  };
  visit(start);
  return out;
}

export function pruneExpandedDirs(
  expandedDirs: ReadonlySet<string>,
  validFolders: { has(path: string): boolean }
): Set<string> {
  const next = new Set<string>();
  for (const dir of expandedDirs) {
    if (validFolders.has(dir)) {
      next.add(dir);
    }
  }
  return next;
}
