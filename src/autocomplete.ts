import type { SyncStore } from "./sync";

/**
 * Reusable token autocompletion for quick-add inputs.
 *
 * When the caret is inside a word starting with `#` (project) or `@`
 * (label), a suggestion popup lists matching names from the synced
 * store. Arrow keys navigate, Enter/Tab accept (replacing the partial
 * token with the exact name — quoted when it contains spaces), Escape
 * or moving the caret out dismisses. Unknown tokens are never
 * suggested: only existing projects/labels appear, per design.
 */

/** The word (token) containing the caret, if it starts with # or @.
 * Pure function — unit-tested directly. */
export function tokenAtCaret(
  value: string,
  caret: number,
): { token: string; start: number } | null {
  const pos = Math.min(Math.max(caret, 0), value.length);
  const before = value.slice(0, pos);
  const after = value.slice(pos);
  const left = before.match(/[^\s]+$/)?.[0] ?? "";
  const right = after.match(/^[^\s]+/)?.[0] ?? "";
  const word = left + right;
  if (!word || (word[0] !== "#" && word[0] !== "@") || word.length < 2) return null;
  return { token: word, start: pos - left.length };
}

/** Render an accepted name back into quick-add syntax: quoted when
 * the name has spaces. Pure function — unit-tested directly. */
export function formatAcceptedToken(prefix: "#" | "@", name: string): string {
  return /\s/.test(name) ? `${prefix}"${name}"` : prefix + name;
}

export interface AutocompleteHandle {
  /** Remove listeners and dismiss any open popup. Call on unload. */
  destroy(): void;
  /** True while the suggestion popup is open — callers should defer
   * their own Enter/Tab/Escape handling while this is true. */
  isOpen(): boolean;
}

interface PopupState {
  el: HTMLElement;
  items: string[];
  selected: number;
  /** The input word being completed, including its #/@ prefix. */
  token: string;
  /** Index in input.value where the token starts. */
  start: number;
}

export function attachAutocomplete(
  input: HTMLInputElement,
  engine: SyncStore,
  opts?: { /** Custom positioning host (defaults to document.body). */
    host?: HTMLElement },
): AutocompleteHandle {
  let popup: PopupState | null = null;
  // Set while accepting a suggestion: the synthetic input event we
  // dispatch would otherwise re-open the popup for the just-completed
  // token, forcing the user to Escape after every accept.
  let suppressNextShow = false;

  const listNames = (prefix: "#" | "@"): string[] => {
    const source =
      prefix === "#"
        ? [...engine.projects.values()].filter((p) => !p.deleted_at && !p.archived)
        : [...engine.labels.values()].filter((l) => !l.deleted_at);
    return source.map((x) => x.name).sort((a, b) => a.localeCompare(b));
  };

  /** The word (token) containing the caret, if it starts with # or @. */
  const currentToken = () =>
    tokenAtCaret(input.value, input.selectionStart ?? input.value.length);

  const dismiss = () => {
    if (popup) {
      popup.el.remove();
      popup = null;
    }
  };

  const show = (token: string, start: number) => {
    const prefix = token[0] as "#" | "@";
    const query = token.slice(1).toLowerCase();
    const matches = listNames(prefix).filter(
      (name) => name.toLowerCase().includes(query),
    );
    if (matches.length === 0) {
      dismiss();
      return;
    }

    if (!popup) {
      const el = createDiv({ cls: "ot-autocomplete" });
      // activeDocument (Obsidian global) — correct document even in
      // popout windows.
      (opts?.host ?? activeDocument.body).appendChild(el);
      popup = { el, items: matches, selected: 0, token, start };
    } else {
      popup.items = matches;
      popup.selected = 0;
      popup.token = token;
      popup.start = start;
    }

    popup.el.empty();
    const max = 8;
    popup.items.slice(0, max).forEach((name, i) => {
      const item = popup!.el.createDiv({
        cls: "ot-autocomplete-item" + (i === popup!.selected ? " is-active" : ""),
      });
      item.createSpan({ cls: "ot-autocomplete-prefix", text: prefix });
      item.createSpan({ text: name });
      item.onclick = () => {
        accept(name);
      };
    });
    if (matches.length > max) {
      popup.el.createDiv({ cls: "ot-autocomplete-more" });
    }
    position();
  };

  const position = () => {
    if (!popup) return;
    // Position below the input. A pixel-accurate caret tracker would be
    // nicer but requires DOM range math; below-the-field is what
    // Obsidian's own suggesters do and reads fine for one-line inputs.
    // Static "fixed" placement lives in styles.css (.ot-autocomplete);
    // only the coordinates are dynamic.
    const rect = input.getBoundingClientRect();
    popup.el.setCssProps({
      left: `${rect.left}px`,
      top: `${rect.bottom + 4}px`,
      width: `${Math.max(rect.width, 220)}px`,
    });
  };

  const accept = (name: string) => {
    if (!popup) return;
    const { token, start } = popup;
    const quoted = formatAcceptedToken(token[0] as "#" | "@", name);
    input.value =
      input.value.slice(0, start) + quoted + input.value.slice(start + token.length);
    const caret = start + quoted.length;
    input.setSelectionRange(caret, caret);
    dismiss();
    input.focus();
    suppressNextShow = true;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const p = popup;
    if (!p) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.key === "ArrowDown" ? 1 : -1;
      const visible = Math.min(p.items.length, 8);
      p.selected = (p.selected + delta + visible) % visible;
      const items = p.el.querySelectorAll(".ot-autocomplete-item");
      items.forEach((item, i) => {
        item.classList.toggle("is-active", i === p.selected);
      });
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      const name = p.items[p.selected];
      if (name) accept(name);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      dismiss();
    }
  };

  const onInput = () => {
    if (suppressNextShow) {
      suppressNextShow = false;
      return;
    }
    const cur = currentToken();
    if (cur) show(cur.token, cur.start);
    else dismiss();
  };

  const onBlur = () => {
    // Delay so a click on an item still registers before removal.
    window.setTimeout(dismiss, 150);
  };

  input.addEventListener("input", onInput);
  input.addEventListener("keydown", onKeyDown);
  input.addEventListener("blur", onBlur);

  return {
    destroy() {
      dismiss();
      input.removeEventListener("input", onInput);
      input.removeEventListener("keydown", onKeyDown);
      input.removeEventListener("blur", onBlur);
    },
    isOpen: () => popup !== null,
  };
}
