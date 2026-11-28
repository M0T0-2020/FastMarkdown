import { Fragment, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { createPortal } from "react-dom";

export type FilePaths = {
  absolute_path?: string;
  relative_path?: string;
};

export type FileMenuHandlers = (file: FilePaths, noteId: string, tabId?: string) => {
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
};

export interface FileMenuTarget {
  file: FilePaths;
  noteId: string;
  tabId?: string;
  folderPath?: string;
  trigger: HTMLElement;
  x: number;
  y: number;
}

interface MenuItem {
  label: string;
  run: () => void;
  disabled?: boolean;
}

export function FileContextMenu({ target, groups, onDismiss }: {
  target: FileMenuTarget;
  groups: MenuItem[][];
  onDismiss: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current!;
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(target.x, window.innerWidth - width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(target.y, window.innerHeight - height - 8))}px`;
  }, [target, groups]);

  useLayoutEffect(() => {
    menuRef.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [target]);

  useLayoutEffect(() => {
    const outside = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node)) onDismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
    };
  }, [onDismiss]);

  const dismissAndRestoreFocus = () => {
    onDismiss();
    target.trigger.focus({ preventScroll: true });
  };

  return createPortal(
    <div
      ref={menuRef}
      className="file-context-menu"
      role="menu"
      aria-label="ファイルの操作"
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") {
          event.stopPropagation();
          if (event.key === "Escape") event.preventDefault();
          dismissAndRestoreFocus();
          return;
        }

        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const items = Array.from(menuRef.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        if (!items.length) return;
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      }}
    >
      {groups.filter((items) => items.length > 0).map((items, index) => (
        <Fragment key={items[0].label}>
          {index > 0 && <hr className="file-context-sep" />}
          <div role="group">
            {items.map((item) => (
              <button key={item.label} type="button" role="menuitem" tabIndex={-1} title={item.label} disabled={item.disabled} onClick={() => {
                dismissAndRestoreFocus();
                item.run();
              }}>{item.label}</button>
            ))}
          </div>
        </Fragment>
      ))}
    </div>,
    document.body
  );
}

