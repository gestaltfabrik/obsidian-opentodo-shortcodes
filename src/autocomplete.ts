import type { SyncStore } from "./sync";
import { tf } from "./i18n";

/**
 * Reusable token autocompletion for quick-add inputs.
 *
 * When the caret is inside a word starting with `#` (project) or `@`
 * (label), a suggestion popup lists matching names from the synced
 * store. Arrow keys navigate, Enter/Tab accept (replacing the partial
 * token with the exact name — quoted when it contains spaces), Escape
 * or moving the caret out dismisses. When `onCreate` is wired and the
 * typed name matches nothing exactly (2 characters minimum), a last row
 * offers to create it on the server.
 */

/**
 * The #/@ token containing the caret, if any. A quoted token
 * (`#"Nom avec espaces"`, `@"urgenta mare"`) counts as one token, spaces
 * included: it runs to its closing quote, or to the end of the field while
 * that quote is still open. It has to be read as a whole, otherwise the
 * caret leaves the token at the first space and the popup closes before the
 * name can be created. Anything else is a run of non-space characters, as
 * before. Pure function - unit-tested directly.
 */
export function tokenAtCaret(
  value: string,
  caret: number,
): { token: string; start: number } | null {
  const pos = Math.min(Math.max(caret, 0), value.length);
  let i = 0;
  while (i < value.length) {
    if (/\s/.test(value[i])) {
      i++;
      continue;
    }
    const start = i;
    const quoted = (value[i] === "#" || value[i] === "@") && value[i + 1] === '"';
    let end: number;
    if (quoted) {
      const close = value.indexOf('"', i + 2);
      end = close < 0 ? value.length : close + 1;
    } else {
      end = i;
      while (end < value.length && !/\s/.test(value[end])) end++;
    }
    if (pos >= start && pos <= end) {
      const token = value.slice(start, end);
      if ((token[0] !== "#" && token[0] !== "@") || token.length < 2) return null;
      return { token, start };
    }
    i = Math.max(end, i + 1);
  }
  return null;
}

/**
 * Render an accepted name back into quick-add syntax: quoted when the name
 * has spaces. Pure function — unit-tested directly.
 *
 * The syntax has no escape for a double quote (a quoted token ends at the
 * first one), so a name carrying a quote cannot be written back at all: the
 * popup never offers one (see show), which is what keeps this function's
 * output a valid token (B87).
 */
export function formatAcceptedToken(prefix: "#" | "@", name: string): string {
  return /\s/.test(name) ? `${prefix}"${name}"` : prefix + name;
}

/**
 * The name being typed in a `#project` / `@label` token: the quotes of the
 * quoted form (`@"urgent"`, or an unfinished `@"urg`) are syntax, not part
 * of the name. They must not reach the suggestion filter nor the name
 * offered for creation: that is how a label literally named `"urgent"`,
 * quotes included, used to be created. Pure function - unit-tested directly.
 */
export function typedName(token: string): string {
  const raw = token.slice(1);
  if (!raw.startsWith('"')) return raw;
  const inner = raw.slice(1);
  return inner.endsWith('"') ? inner.slice(0, -1) : inner;
}

/**
 * The names the popup offers for what was typed: substring match, ignoring
 * case, and never a name carrying a double quote. Such a name cannot be
 * written back in the quick-add syntax (a quoted token `#"…"` ends at the
 * first quote): accepting it used to insert `#"Client "Est""`, which the
 * parser read as `Client ` and nothing attached (B87). Creation refuses those
 * names already; this keeps the ones that came from the server out too.
 * Pure function - unit-tested directly.
 */
export function matchNames(names: string[], typed: string): string[] {
  const query = typed.toLowerCase();
  return names.filter((name) => name.toLowerCase().includes(query) && !name.includes('"'));
}

/** Existing names of one kind (# project, @ label), sorted, live ones only.
 * Shared with the "create" modals' duplicate check. */
export function listNames(engine: SyncStore, prefix: "#" | "@"): string[] {
  const source =
    prefix === "#"
      ? [...engine.projects.values()].filter((p) => !p.deleted_at && !p.archived)
      : [...engine.labels.values()].filter((l) => !l.deleted_at);
  return source.map((x) => x.name).sort((a, b) => a.localeCompare(b));
}

/**
 * Whether a field offers this kind of token. A caller that cannot honour one
 * of them opts out through `prefixes` (the subtask modal, whose title cannot
 * name a project); with no restriction both kinds are offered.
 */
export function acceptsPrefix(prefix: "#" | "@", prefixes?: Array<"#" | "@">): boolean {
  return !prefixes || prefixes.includes(prefix);
}

/**
 * True when a name carries a double quote. The quick-add syntax cannot write
 * such a name back (the quote opens the quoted form of a token), so it is
 * refused everywhere a name is created: the popup never offers it
 * (`createCandidate`, B87) and the create modals refuse it (B102).
 */
export function nameHasQuote(name: string): boolean {
  return name.includes('"');
}

/**
 * The name the popup may offer to create, or null when it must not be
 * offered: too short (2 characters minimum, trimmed), no letter at all
 * ("#42", "#2024" is a ticket reference, not a project) or an existing name
 * already matches it (ignoring case — creating it would only add a
 * look-alike). Pure function — unit-tested directly.
 */
export function createCandidate(typed: string, matches: string[]): string | null {
  const name = typed.trim();
  if (name.length < 2) return null;
  if (!/\p{L}/u.test(name)) return null;
  // A quote cannot be written back in the quick-add syntax (it opens the
  // quoted form), so a name carrying one would be unusable.
  if (nameHasQuote(name)) return null;
  const lower = name.toLowerCase();
  return matches.some((n) => n.toLowerCase() === lower) ? null : name;
}

export interface AutocompleteHandle {
  /** Remove listeners and dismiss any open popup. Call on unload. */
  destroy(): void;
  /** True while the suggestion popup is open — callers should defer
   * their own Enter/Tab/Escape handling while this is true. */
  isOpen(): boolean;
  /** True while an entity creation is in flight (the popup is closed, the
   * POST is running): callers must not treat the field as abandoned. Outlives
   * the field when the caller passed a `busyState` holder. */
  isBusy(): boolean;
}

/** One row of the popup: an existing name, or the "create it" offer. */
type Row = { kind: "name"; name: string } | { kind: "create"; name: string };

interface PopupState {
  el: HTMLElement;
  rows: Row[];
  selected: number;
  /** The input word being completed, including its #/@ prefix. */
  token: string;
  /** Index in input.value where the token starts. */
  start: number;
}

/** Where the "creation in flight" flag lives. Give a holder that outlives the
 * field (a block keeps its draft across redraws) and the autocomplete
 * attached to the rebuilt field is still busy. */
export interface AutocompleteBusyState {
  creating: boolean;
}

export function attachAutocomplete(
  input: HTMLInputElement,
  engine: SyncStore,
  opts?: {
    /** Custom positioning host (defaults to document.body). */
    host?: HTMLElement;
    /** Create a project/label; true when it now exists (token completed). */
    onCreate?: (prefix: "#" | "@", name: string) => Promise<boolean>;
    /**
     * Kinds of token the popup offers, both by default. The subtask modal
     * passes `["@"]`: a subtask stays in its parent's project, so its title
     * cannot name a project.
     */
    prefixes?: Array<"#" | "@">;
    /**
     * Called with the whole field value after a token was completed (name
     * picked or entity created). Lets a caller keep its own copy of the
     * draft: creating an entity notifies the store, which may redraw — and
     * so replace — the field while the callback is in flight.
     */
    onComplete?: (value: string) => void;
    /**
     * Flag holder for the "+ Create" POST (defaults to a private one). The
     * creation notifies the store, which redraws the field: without a holder
     * the fresh autocomplete would report "not busy" and an Enter pressed
     * meanwhile would submit the form with the token still unresolved.
     */
    busyState?: AutocompleteBusyState;
  },
): AutocompleteHandle {
  let popup: PopupState | null = null;
  // Set while a "+ Create" POST runs: the popup is already closed, but the
  // field is still being worked on (token completion comes next).
  const busy: AutocompleteBusyState = opts?.busyState ?? { creating: false };
  // Set while accepting a suggestion: the synthetic input event we
  // dispatch would otherwise re-open the popup for the just-completed
  // token, forcing the user to Escape after every accept.
  let suppressNextShow = false;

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
    // A caller that cannot honour this kind of token stays quiet about it.
    if (!acceptsPrefix(prefix, opts?.prefixes)) {
      dismiss();
      return;
    }
    const typed = typedName(token);
    const matches = matchNames(listNames(engine, prefix), typed);
    const createName = opts?.onCreate ? createCandidate(typed, matches) : null;
    if (matches.length === 0 && !createName) {
      dismiss();
      return;
    }

    const max = 8;
    const room = createName ? max - 1 : max;
    const rows: Row[] = matches.slice(0, room).map((name) => ({ kind: "name" as const, name }));
    if (createName) rows.push({ kind: "create", name: createName });

    if (!popup) {
      const el = createDiv({ cls: "ot-autocomplete" });
      // Clicking a row must not move the focus out of the field: the blur
      // would fire a caller's own blur handler (the inline title editor
      // saves on blur) and swallow the click.
      el.addEventListener("mousedown", (e) => e.preventDefault());
      // activeDocument (Obsidian global) — correct document even in
      // popout windows.
      (opts?.host ?? activeDocument.body).appendChild(el);
      popup = { el, rows, selected: 0, token, start };
    } else {
      popup.rows = rows;
      popup.selected = 0;
      popup.token = token;
      popup.start = start;
    }

    popup.el.empty();
    popup.rows.forEach((row, i) => {
      const active = i === popup!.selected ? " is-active" : "";
      if (row.kind === "create") {
        const item = popup!.el.createDiv({
          cls: "ot-autocomplete-item ot-autocomplete-create" + active,
        });
        item.createSpan({ cls: "ot-autocomplete-create-text", text: tf("autocomplete.create")(row.name) });
        item.onclick = () => void acceptCreate(row.name);
        return;
      }
      const item = popup!.el.createDiv({ cls: "ot-autocomplete-item" + active });
      item.createSpan({ cls: "ot-autocomplete-prefix", text: prefix });
      item.createSpan({ text: row.name });
      item.onclick = () => {
        accept(row.name);
      };
    });
    if (matches.length > room) {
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

  /** Replace the token being completed with `quoted`, caret after it. */
  const completeToken = (prefix: "#" | "@", name: string, token: string, start: number) => {
    const quoted = formatAcceptedToken(prefix, name);
    input.value =
      input.value.slice(0, start) + quoted + input.value.slice(start + token.length);
    const caret = start + quoted.length;
    input.setSelectionRange(caret, caret);
    dismiss();
    input.focus();
    suppressNextShow = true;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    opts?.onComplete?.(input.value);
  };

  const accept = (name: string) => {
    if (!popup) return;
    completeToken(popup.token[0] as "#" | "@", name, popup.token, popup.start);
  };

  /** Create the typed name on the server, then complete the token. */
  const acceptCreate = async (name: string) => {
    const p = popup;
    if (!p || !opts?.onCreate) return;
    const { token, start } = p;
    const prefix = token[0] as "#" | "@";
    // The text this creation was asked from. Typing goes on while the POST
    // runs, and completing the token from the old offsets then overwrote what
    // had been typed in between: `@urg` + `ent meeting` gave
    // `@urgentent meeting`.
    const asked = input.value;
    dismiss();
    busy.creating = true;
    let ok: boolean;
    try {
      ok = await opts.onCreate(prefix, name);
    } finally {
      busy.creating = false;
    }
    if (!ok) {
      // The failure notice already explained what went wrong; the text
      // stays in the field so nothing is lost.
      input.focus();
      return;
    }
    // The field moved on: leave it alone. The entity exists now, so the popup
    // offers it the next time the token is typed (or clicked into).
    if (input.value !== asked) return;
    completeToken(prefix, name, token, start);
  };

  /**
   * A key the popup acted on must not reach the field's own handler: the
   * popup closes synchronously (dismiss/accept), so a handler registered
   * after this one would see a closed popup and submit the form — creating
   * the task before the "+ Create" POST has completed its token.
   */
  const stop = (e: KeyboardEvent) => {
    e.stopPropagation();
    e.stopImmediatePropagation();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const p = popup;
    if (!p) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      stop(e);
      const delta = e.key === "ArrowDown" ? 1 : -1;
      const visible = p.rows.length;
      p.selected = (p.selected + delta + visible) % visible;
      const items = p.el.querySelectorAll(".ot-autocomplete-item");
      items.forEach((item, i) => {
        item.classList.toggle("is-active", i === p.selected);
      });
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      stop(e);
      const row = p.rows[p.selected];
      if (!row) return;
      if (row.kind === "create") void acceptCreate(row.name);
      else accept(row.name);
    } else if (e.key === "Escape") {
      stop(e);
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

  /**
   * Same as onInput, for the events that move the caret without typing:
   * clicking in a token (or walking into it with the arrow keys) shows the
   * popup for it, so an existing "#name" or "@name" can be completed, or
   * created with the "+ Create" row, without retyping it.
   */
  const showAtCaret = () => {
    const cur = currentToken();
    if (cur) show(cur.token, cur.start);
    else dismiss();
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
      showAtCaret();
    }
  };

  const onBlur = () => {
    // Delay so a click on an item still registers before removal.
    window.setTimeout(dismiss, 150);
  };

  input.addEventListener("input", onInput);
  input.addEventListener("keydown", onKeyDown);
  input.addEventListener("keyup", onKeyUp);
  input.addEventListener("click", showAtCaret);
  input.addEventListener("blur", onBlur);

  return {
    destroy() {
      dismiss();
      input.removeEventListener("input", onInput);
      input.removeEventListener("keydown", onKeyDown);
      input.removeEventListener("keyup", onKeyUp);
      input.removeEventListener("click", showAtCaret);
      input.removeEventListener("blur", onBlur);
    },
    isOpen: () => popup !== null,
    isBusy: () => busy.creating,
  };
}
