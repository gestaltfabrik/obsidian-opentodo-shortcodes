import { Modal, App, Notice } from "obsidian";
import type { Editor } from "obsidian";
import { t, tf } from "./i18n";
import type { SyncStore } from "./sync";
import type { Task } from "./types";
import { parseFilter } from "./filter/parser";
import { errorMessage } from "./neterror";
import { selectTasks, normalPriority } from "./tasklist";
import type { FilterNode } from "./filter/parser";

/** One filter condition row in the builder. */
export interface BuilderCondition {
  /** Condition kind — drives the value control and code generation. */
  type:
    | "due" | "deadline" | "created"
    | "project" | "noproject" | "nolabels"
    | "label" | "priority" | "keyword"
    | "search" | "energy" | "section";
  /** Comparison operator, for date fields only. */
  op: "=" | "<" | "<=" | ">=" | ">";
  /** Raw value; interpretation depends on `type`. */
  value: string;
}

/** Block options as edited in the builder. */
interface BuilderOptions {
  sort: "" | "priority" | "due" | "created" | "title";
  sortDesc: boolean;
  limit: number | null;
  more: number | null;
  subtasks: boolean;
  sections: boolean;
  showCompleted: boolean;
  noinput: boolean;
  noMeta: boolean;
}

const DATE_VALUE_CHOICES = ["today", "tomorrow", "yesterday", "friday", "this week", "next week", "next month"];
const KEYWORD_CHOICES = ["overdue", "today", "tomorrow", "someday", "blocked", "available", "assigned", "unassigned", "origin", "notes", "sector", "carried", "billable", "area", "tracked", "completed", "no date", "no project", "no labels"];

/**
 * Modal that lets users assemble an `opentodo` code block through UI
 * controls instead of writing filter syntax by hand. Generates the block
 * code live, shows matching tasks as a preview, and either inserts it at
 * the cursor or copies it to the clipboard.
 */
export class BlockBuilderModal extends Modal {
  private conditions: BuilderCondition[] = [];
  private connector: "and" | "or" = "and";
  private opts: BuilderOptions = {
    sort: "",
    sortDesc: false,
    limit: null,
    more: null,
    subtasks: false,
    sections: false,
    showCompleted: false,
    noinput: false,
    noMeta: false,
  };

  constructor(
    app: App,
    private engine: SyncStore,
    private onInsert: (editor: Editor, code: string) => void,
    private activeEditor: () => Editor | null,
  ) {
    super(app);
  }

  onOpen() {
    this.contentEl.addClass("opentodo-builder");
    this.titleEl.setText(t("builder.title"));
    this.renderAll();
  }

  /* ── Full re-render (state is small, no granularity needed) ── */

  private renderAll() {
    const el = this.contentEl;
    el.empty();

    /* Section: filter conditions */
    el.createEl("h3", { text: t("builder.filter") });
    const condHost = el.createDiv({ cls: "opentodo-builder-conditions" });
    this.conditions.forEach((cond, idx) => {
      condHost.appendChild(this.renderConditionRow(cond, idx));
    });
    condHost.createEl("button", {
      cls: "opentodo-builder-add",
      text: t("builder.add-condition"),
    }).onclick = () => {
      this.conditions.push({ type: "keyword", op: "=", value: "overdue" });
      this.renderAll();
    };

    /* Section: block options */
    el.createEl("h3", { text: t("builder.options") });
    this.renderOptions(el);

    /* Section: code preview */
    el.createEl("h3", { text: t("builder.code-preview") });
    const preview = el.createDiv({ cls: "opentodo-builder-code" });
    preview.setText(this.buildCode());
    const copyBtn = el.createEl("button", {
      cls: "opentodo-builder-copy mod-cta",
      text: t("builder.copy"),
    });
    copyBtn.onclick = async () => {
      // Clipboard write only, on explicit user click, of content the
      // user just built in this modal (the block code). No clipboard
      // reads anywhere in the plugin — this is the flagged-but-fine
      // usage the community-plugin scanner reports.
      await navigator.clipboard.writeText(this.buildCode());
      new Notice(t("builder.copied"));
    };
    el.appendChild(copyBtn);

    /* Section: matching tasks */
    el.createEl("h3", { text: t("builder.task-preview") });
    const listEl = el.createDiv({ cls: "opentodo-builder-tasks" });
    const matchCount = this.renderTaskPreview(listEl);

    /* Footer */
    const footer = el.createDiv({ cls: "opentodo-builder-footer" });
    const info = footer.createDiv({ cls: "opentodo-builder-info" });
    info.setText(tf("builder.match-count")(matchCount));
    const actions = footer.createDiv({ cls: "opentodo-builder-actions" });
    actions.createEl("button", { text: t("builder.cancel") }).onclick = () => this.close();
    // Opened from the ribbon there is no editor to insert into: the button
    // is not offered (Copy above still works).
    if (this.activeEditor()) {
      actions.createEl("button", {
        cls: "mod-cta",
        text: t("builder.insert"),
      }).onclick = () => {
        const editor = this.activeEditor();
        if (!editor) return;
        this.onInsert(editor, this.buildCode());
        this.close();
      };
    }
  }

  /* ── One condition row ── */

  private renderConditionRow(cond: BuilderCondition, idx: number): HTMLElement {
    const row = createDiv({ cls: "opentodo-builder-condition" });

    if (idx > 0) {
      const conn = row.createEl("button", {
        cls: "opentodo-builder-connector",
        text: this.connector === "and" ? t("builder.and") : t("builder.or"),
      });
      conn.onclick = () => {
        this.connector = this.connector === "and" ? "or" : "and";
        this.renderAll();
      };
    }

    const typeNames: Array<[BuilderCondition["type"], string]> = [
      ["due", t("builder.type.due")],
      ["deadline", t("builder.type.deadline")],
      ["created", t("builder.type.created")],
      ["project", t("builder.type.project")],
      ["noproject", t("builder.type.noproject")],
      ["nolabels", t("builder.type.nolabels")],
      ["label", t("builder.type.label")],
      ["priority", t("builder.type.priority")],
      ["keyword", t("builder.type.keyword")],
      ["search", t("builder.type.search")],
      ["energy", t("builder.type.energy")],
      ["section", t("builder.type.section")],
    ];
    const setType = (v: string) => {
      cond.type = v as BuilderCondition["type"];
      cond.op = "=";
      cond.value = defaultValueFor(cond.type, this.engine);
    };
    const typeSelect = createBuilderSelect(
      row, typeNames.map(([id, label]) => ({ value: id, label })),
      cond.type,
      (v) => {
        setType(v);
        this.renderAll();
      },
    );
    if (typeSelect.fallback !== null) setType(typeSelect.fallback);

    /** A select of values: the choice lands in `cond.value` and redraws. */
    const valueSelect = (options: Array<{ value: string; label: string }>): void => {
      const sel = createBuilderSelect(row, options, cond.value, (v) => {
        cond.value = v;
        this.renderAll();
      });
      if (sel.fallback !== null) cond.value = sel.fallback;
    };

    const isDate = cond.type === "due" || cond.type === "deadline" || cond.type === "created";
    if (isDate) {
      const opSelect = createBuilderSelect(
        row,
        ["=", "<", "<=", ">=", ">"].map((op) => ({ value: op, label: op })),
        cond.op,
        (v) => { cond.op = v as BuilderCondition["op"]; this.renderAll(); },
      );
      if (opSelect.fallback !== null) cond.op = opSelect.fallback as BuilderCondition["op"];
      valueSelect(DATE_VALUE_CHOICES.map((v) => ({ value: v, label: v })));
    } else if (cond.type === "project") {
      const projects = [...this.engine.projects.values()]
        .filter((p) => !p.deleted_at && !p.archived)
        .sort((a, b) => a.name.localeCompare(b.name));
      valueSelect(projects.map((p) => ({ value: p.name, label: "#" + p.name })));
    } else if (cond.type === "label") {
      const labels = [...this.engine.labels.values()]
        .filter((l) => !l.deleted_at)
        .sort((a, b) => a.name.localeCompare(b.name));
      valueSelect(labels.map((l) => ({ value: l.name, label: "@" + l.name })));
    } else if (cond.type === "priority") {
      valueSelect(["p1", "p2", "p3", "p4"].map((v) => ({ value: v, label: v })));
    } else if (cond.type === "keyword") {
      valueSelect(KEYWORD_CHOICES.map((v) => ({ value: v, label: v })));
    } else if (cond.type === "energy") {
      valueSelect(["deep", "medium", "low"].map((v) => ({ value: v, label: v })));
    } else if (cond.type === "search" || cond.type === "section") {
      // Free-text input below
    } else {
      // noproject / nolabels: flag only, no value control
    }

    if (cond.type === "search" || cond.type === "section") {
      const input = row.createEl("input", {
        cls: "opentodo-builder-input",
        type: "text",
      });
      input.placeholder = cond.type === "search"
        ? t("builder.search-placeholder")
        : t("builder.section-placeholder");
      input.value = cond.value;
      input.oninput = () => { cond.value = input.value; this.updatePreviewOnly(); };
    }

    const rm = row.createEl("button", { cls: "opentodo-builder-remove", text: "✕" });
    rm.onclick = () => {
      this.conditions.splice(idx, 1);
      this.renderAll();
    };

    return row;
  }

  /* ── Block options ── */

  private renderOptions(el: HTMLElement) {
    const row = el.createDiv({ cls: "opentodo-builder-optrow" });

    const mkToggle = (label: string, on: boolean, cb: (v: boolean) => void) => {
      const b = row.createEl("button", {
        cls: "opentodo-builder-opt" + (on ? " is-on" : ""),
        text: label,
      });
      b.onclick = () => { cb(!on); };
      return b;
    };

    mkToggle(t("builder.opt.subtasks"), this.opts.subtasks, (v) => { this.opts.subtasks = v; this.renderAll(); });
    mkToggle(t("builder.opt.sections"), this.opts.sections, (v) => { this.opts.sections = v; this.renderAll(); });
    mkToggle(t("builder.opt.show-completed"), this.opts.showCompleted, (v) => { this.opts.showCompleted = v; this.renderAll(); });
    mkToggle(t("builder.opt.noinput"), this.opts.noinput, (v) => { this.opts.noinput = v; this.renderAll(); });
    mkToggle(t("builder.opt.nometa"), this.opts.noMeta, (v) => { this.opts.noMeta = v; this.renderAll(); });

    // Sort: dropdown + desc checkbox
    const sortWrap = row.createDiv({ cls: "opentodo-builder-opt opentodo-builder-opt-select" });
    sortWrap.createSpan({ text: t("builder.opt.sort") });
    const sortSelect = createBuilderSelect(
      sortWrap,
      [
        { value: "", label: t("builder.opt.sort-default") },
        { value: "priority", label: t("builder.opt.sort-priority") },
        { value: "due", label: t("builder.opt.sort-due") },
        { value: "created", label: t("builder.opt.sort-created") },
        { value: "title", label: t("builder.opt.sort-title") },
      ],
      this.opts.sort,
      (v) => { this.opts.sort = v as BuilderOptions["sort"]; this.renderAll(); },
    );
    if (sortSelect.fallback !== null) this.opts.sort = sortSelect.fallback as BuilderOptions["sort"];
    const desc = sortWrap.createEl("input", { type: "checkbox" });
    desc.checked = this.opts.sortDesc;
    desc.onchange = () => { this.opts.sortDesc = desc.checked; this.renderAll(); };
    sortWrap.createSpan({ text: " desc" });

    // Limit
    const limitWrap = row.createDiv({ cls: "opentodo-builder-opt" });
    limitWrap.createSpan({ text: t("builder.opt.limit") });
    const limitInput = limitWrap.createEl("input", {
      type: "number",
      cls: "opentodo-builder-num",
    });
    limitInput.min = "1";
    limitInput.value = this.opts.limit ? String(this.opts.limit) : "";
    limitInput.onchange = () => {
      this.opts.limit = limitInput.value ? parseInt(limitInput.value, 10) : null;
      this.renderAll();
    };

    // More
    const moreWrap = row.createDiv({ cls: "opentodo-builder-opt" });
    moreWrap.createSpan({ text: t("builder.opt.more") });
    const moreInput = moreWrap.createEl("input", {
      type: "number",
      cls: "opentodo-builder-num",
    });
    moreInput.min = "1";
    moreInput.value = this.opts.more ? String(this.opts.more) : "";
    moreInput.onchange = () => {
      this.opts.more = moreInput.value ? parseInt(moreInput.value, 10) : null;
      this.renderAll();
    };
  }

  /* ── Code generation ── */

  private buildFilterString(): string {
    return buildFilterCode(this.conditions, this.connector);
  }

  buildCode(): string {
    const filter = this.buildFilterString().trim();
    const lines: string[] = filter ? [filter] : [];
    if (this.opts.sort) lines.push(`sort: ${this.opts.sort}${this.opts.sortDesc ? " desc" : ""}`);
    if (this.opts.limit) lines.push(`limit: ${this.opts.limit}`);
    if (this.opts.more) lines.push(`more: ${this.opts.more}`);
    if (this.opts.subtasks) lines.push("subtasks");
    if (this.opts.sections) lines.push("sections");
    if (this.opts.showCompleted) lines.push("show: completed");
    if (this.opts.noinput) lines.push("noinput");
    if (this.opts.noMeta) lines.push("nometa");
    return "```opentodo\n" + lines.join("\n") + "\n```";
  }

  /* ── Matching tasks (real evaluation via the plugin's filter engine) ── */

  /**
   * The "matching tasks" list of the preview, drawn into `host` (emptied
   * first: a keystroke redraws it without rebuilding the modal, which would
   * take the focus out of the field being typed in). Returns the number of
   * matching tasks, for the footer counter.
   */
  private renderTaskPreview(host: HTMLElement): number {
    host.empty();
    const { tasks, error } = this.matchingTasks();
    if (error) {
      // The inserted block would show a red filter-error banner: claiming
      // "no task matches" here would promise the opposite.
      host.createDiv({ cls: "opentodo-builder-empty", text: tf("filter-error")(error) });
      return 0;
    }
    if (tasks.length === 0) {
      host.createDiv({ cls: "opentodo-builder-empty", text: t("builder.no-match") });
      return 0;
    }
    const max = 8;
    tasks.slice(0, max).forEach((task) => {
      const row = host.createDiv({ cls: "opentodo-builder-task" });
      const prio = normalPriority(task.priority);
      const badge = row.createSpan({ cls: "opentodo-builder-prio", text: `p${prio}` });
      badge.style.color = `var(--ot-p${prio})`;
      row.createSpan({ text: task.title });
      const meta = row.createSpan({ cls: "opentodo-builder-meta" });
      const parts: string[] = [];
      if (task.due) parts.push(task.due.date);
      const proj = this.engine.getProjectName(task.project_id);
      if (proj) parts.push(proj);
      meta.setText(parts.join(" · "));
    });
    if (tasks.length > max) {
      host.createDiv({
        cls: "opentodo-builder-more",
        text: tf("builder.match-count")(tasks.length),
      });
    }
    return tasks.length;
  }

  /**
   * An empty filter is an `all` node: `selectTasks` applies the same rules
   * as a rendered block (visibility, root tasks unless the filter targets
   * subtasks, the `subtasks` expansion, `show: completed`, the chosen sort),
   * so the preview and its counter cannot promise rows the block hides. A
   * filter that does not parse comes back as an error, not as an empty list.
   */
  private matchingTasks(): { tasks: Task[]; error: string | null } {
    try {
      const node: FilterNode = parseFilter(this.buildFilterString());
      const tasks = selectTasks([...this.engine.tasks.values()], node, this.engine, {
        includeCompleted: this.opts.showCompleted,
        subtasks: this.opts.subtasks,
        sortMode: this.opts.sort === "" ? null : this.opts.sort,
        sortDesc: this.opts.sortDesc,
      });
      return { tasks, error: null };
    } catch (e: unknown) {
      return { tasks: [], error: errorMessage(e) };
    }
  }

  /**
   * Keystroke-level refresh of the preview: the generated code, the list of
   * matching tasks and its counter, without rebuilding the modal (which would
   * take the focus out of the field being typed in). It used to refresh the
   * code only, so the list and the counter stayed on the previous value.
   */
  private updatePreviewOnly() {
    const code = this.contentEl.querySelector(".opentodo-builder-code");
    if (code) code.setText(this.buildCode());
    const list = this.contentEl.querySelector<HTMLElement>(".opentodo-builder-tasks");
    if (!list) return;
    const count = this.renderTaskPreview(list);
    const info = this.contentEl.querySelector(".opentodo-builder-info");
    if (info) info.setText(tf("builder.match-count")(count));
  }
}

/* ── Helpers ── */

/**
 * The filter text the builder's conditions stand for, joined by the chosen
 * connector. Pure, so the code the modal inserts is unit-tested: every value
 * the parser would cut short is quoted the same way a project or label name
 * is (`quoteNameIfNeeded`), the text of a search and the name of a section
 * included (B92: `section:R&D` and `search:a & b` did not parse).
 */
export function buildFilterCode(
  conditions: BuilderCondition[],
  connector: "and" | "or",
): string {
  return conditions.map((cond) => {
    switch (cond.type) {
      case "due":
      case "deadline":
      case "created":
        return `${cond.type} ${cond.op} ${cond.value}`;
      case "project":
        return cond.value ? `#${quoteNameIfNeeded(cond.value)}` : "";
      case "noproject": return "no project";
      case "nolabels": return "no labels";
      case "label":
        return cond.value ? `@${quoteNameIfNeeded(cond.value)}` : "";
      case "priority": return cond.value;
      case "keyword": return cond.value;
      case "search": return `search:${quoteNameIfNeeded(cond.value || "…")}`;
      case "energy": return `energy:${cond.value}`;
      case "section": return `section:${quoteNameIfNeeded(cond.value || "…")}`;
    }
  }).filter(Boolean).join(connector === "and" ? " & " : " | ");
}

function defaultValueFor(type: BuilderCondition["type"], engine: SyncStore): string {
  switch (type) {
    case "due": case "deadline": case "created": return "today";
    case "project": {
      const p = [...engine.projects.values()]
        .filter((x) => !x.deleted_at && !x.archived)
        .sort((a, b) => a.name.localeCompare(b.name))[0];
      return p?.name ?? "";
    }
    case "label": return "";
    case "priority": return "p1";
    case "keyword": return "overdue";
    case "energy": return "deep";
    default: return "";
  }
}

/**
 * Quote a project/label name in the generated code when the filter syntax
 * would not read it back as typed: a space, one of the term boundaries
 * (`&`, `|`, `!`, parens, comparison chars) or a double quote all end
 * `readName()`, and a leading `#` or `@` would be read as syntax. Quoted, a
 * backslash and a quote are escaped the way `readQuotedName()` expects.
 *
 * `@R&D` used to be emitted as is: the parser read `@R`, failed, and the
 * preview (which swallowed the error) showed "no task matches" while the
 * inserted block showed a filter error.
 */
export function quoteNameIfNeeded(name: string): string {
  if (!/[\s&|!()=<>"]/.test(name) && !/^[#@]/.test(name)) return name;
  const escaped = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

interface BuilderSelect {
  el: HTMLSelectElement;
  /**
   * Value selected in place of `current` when that matched no option (e.g. a
   * project deleted since the sync), or null when nothing was replaced. The
   * caller adopts it right away, in the same render: the UI and the generated
   * code stay in sync without a callback deferred to a timer, which could
   * fire after the modal was closed.
   */
  fallback: string | null;
}

/** Small helper: build a <select> with options, current value and onchange. */
function createBuilderSelect(
  host: HTMLElement,
  options: Array<{ value: string; label: string }>,
  current: string,
  onChange: (value: string) => void,
): BuilderSelect {
  const sel = host.createEl("select", { cls: "opentodo-builder-select" });
  let matched = false;
  for (const o of options) {
    const opt = sel.createEl("option");
    opt.value = o.value;
    opt.textContent = o.label;
    if (o.value === current) {
      opt.selected = true;
      matched = true;
    }
  }
  let fallback: string | null = null;
  if (!matched && options.length > 0) {
    fallback = options[0].value;
    sel.value = fallback;
  }
  sel.onchange = () => onChange(sel.value);
  return { el: sel, fallback };
}
