import { Plugin, PluginSettingTab, Notice, App } from "obsidian";
import type { SettingDefinitionItem } from "obsidian";
import type { PluginSettings, Task, DueDate } from "./types";
import { DEFAULT_SETTINGS } from "./types";
import { OpenTodoAPI } from "./api";
import { SyncEngine } from "./sync";
import { ShortcodeRenderer } from "./renderer";
import { BlockBuilderModal } from "./blockbuilder";
import { QuickAddModal } from "./quickaddmodal";
import { NameModal } from "./namemodal";
import { listNames } from "./autocomplete";
import { createTokenEntity } from "./tokencreate";
import { t, tf, setLocale } from "./i18n";
import { noticeForError } from "./notices";
import { resolveApiToken } from "./secrets";
import { normalizeOutbox } from "./outbox";

/** Repository URL, used by the credits links. */
const REPO_URL = "https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes";

export default class OpenTodoShortcodesPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  api!: OpenTodoAPI;
  sync!: SyncEngine;
  private started = false;
  private renderers = new Set<ShortcodeRenderer>();
  /** The settings tab, to refresh the queue row while it is on screen. */
  private settingsTab: OpenTodoSettingsTab | null = null;

  async onload() {
    await this.loadSettings();
    setLocale();

    this.api = new OpenTodoAPI(this.settings.serverUrl, this.resolveToken());
    this.sync = this.createSyncEngine();

    this.registerMarkdownCodeBlockProcessor("opentodo", (source, el, ctx) => {
      const renderer = new ShortcodeRenderer(
        el,
        source,
        this.sync,
        this.serverBaseUrl(),
        (title, defaults, labels, priority) => this.createTask(title, { ...defaults, sourcePath: ctx.sourcePath }, labels, priority),
        ctx.sourcePath,
        this.app.vault.getName(),
        this.app,
        () => ({
          allowEdit: this.settings.allowEdit,
          inlineEdit: this.settings.inlineEdit,
          allowCreate: this.settings.allowCreate,
          showMeta: this.settings.showMeta,
        }),
      );
      ctx.addChild(renderer);
      // Track live blocks so a rebuilt SyncEngine can be handed to them.
      this.renderers.add(renderer);
      renderer.register(() => this.renderers.delete(renderer));
    });

    this.settingsTab = new OpenTodoSettingsTab(this.app, this);
    this.addSettingTab(this.settingsTab);

    this.addCommand({
      id: "refresh",
      name: t("command.refresh"),
      callback: async () => {
        if (!this.api.configured) {
          new Notice(t("command.not-configured"));
          return;
        }
        try {
          await this.sync.refresh();
        } catch { /* rendered state unchanged */ }
      },
    });

    this.addCommand({
      id: "insert-block",
      name: t("command.insert-block"),
      editorCheckCallback: (checking, editor) => {
        if (checking) return true;
        new BlockBuilderModal(
          this.app,
          this.sync,
          (ed, code) => ed.replaceSelection(code + "\n"),
          () => editor,
        ).open();
      },
    });

    // Same modal as the "Build a block" command, from the ribbon. There is
    // no editor here: the modal hides its Insert button when no note is
    // focused, and Copy still works.
    this.syncRibbonIcon();

    this.addCommand({
      id: "quick-add",
      name: t("command.quick-add"),
      callback: () => {
        if (!this.api.configured) {
          new Notice(t("command.not-configured"));
          return;
        }
        // Origin: the active note, if any (link back from OpenTodo).
        const file = this.app.workspace.getActiveFile();
        new QuickAddModal(
          this.app,
          this.sync,
          (title, defaults, labels, priority) =>
            this.createTask(title, defaults, labels, priority),
          file?.path ?? null,
        ).open();
      },
    });

    this.addCommand({
      id: "create-project",
      name: t("command.create-project"),
      callback: () => this.openCreateModal("#"),
    });

    this.addCommand({
      id: "create-label",
      name: t("command.create-label"),
      callback: () => this.openCreateModal("@"),
    });

    if (this.api.configured) {
      void this.startSync();
      // If the server was unreachable at startup, retry when the app
      // regains focus (covers laptop sleep / network loss scenarios).
      this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
        if (!this.started && this.api.configured && this.sync.loadErrorFromStartup) {
          void this.startSync();
        } else if (!this.started && this.sync.loaded && !this.sync.loadError) {
          // Retry succeeded earlier — mark as started so we don't re-run
          // the initial load on every focus change.
          this.started = true;
        }
      }));
    }

    // The browser says when the network is back: replay the queue (and retry
    // an initial load that failed at startup) right away, instead of waiting
    // for the next poll - up to 30 s. Registered even when not connected, so
    // a connection made later gets it too; the guard inside keeps it inert.
    // Where the event never fires (some mobile webviews), the poll remains
    // the fallback.
    this.registerDomEvent(window, "online", () => {
      if (!this.api.configured) return;
      if (!this.started) void this.startSync();
      else void this.sync.refresh();
    });
  }

  onunload() {
    this.sync.stop();
    this.started = false;
    // Flush what is still waiting in the debounced write: a creation queued
    // in the outbox (or a cache snapshot) made just before quitting must not
    // be lost with the timer.
    void this.saveSettings();
  }

  private async startSync() {
    if (this.started) return;
    this.started = true;
    try {
      await this.sync.start();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      new Notice(tf("sync-failed")(msg));
      this.started = false;
    }
    // start() swallows the failure into sync.loadError; reflect it in the
    // plugin state so the retry-on-focus logic can kick in.
    if (this.sync.loadError) {
      this.started = false;
    }
  }

  /** Ribbon icon opening the block builder (null while hidden). */
  private ribbonEl: HTMLElement | null = null;

  /**
   * Add or remove the ribbon icon to match the setting — called at startup
   * and when the toggle changes (no reload needed).
   */
  syncRibbonIcon(): void {
    const title = t("command.insert-block");
    if (this.settings.ribbonIcon && !this.ribbonEl) {
      this.ribbonEl = this.addRibbonIcon("list-plus", title, () => {
        this.openBlockBuilder();
      });
    } else if (!this.settings.ribbonIcon && this.ribbonEl) {
      this.ribbonEl.detach();
      this.ribbonEl = null;
      // Same cleanup Obsidian runs when the plugin unloads (the register()
      // inside addRibbonIcon): drop the ribbon entry, not only its element,
      // so the ribbon and its configuration stay consistent. Not in the
      // public typings, hence the guard.
      const ribbon = this.app.workspace.leftRibbon as unknown as {
        removeRibbonAction?: (id: string) => void;
      };
      ribbon.removeRibbonAction?.(`${this.manifest.id}:${title}`);
    }
  }

  /** The block builder modal, with the editor of the focused note if any. */
  private openBlockBuilder(): void {
    new BlockBuilderModal(
      this.app,
      this.sync,
      (ed, code) => ed.replaceSelection(code + "\n"),
      () => this.app.workspace.activeEditor?.editor ?? null,
    ).open();
  }

  /**
   * "Create a project" / "Create a label": ask for a name (the modal lists
   * the close existing names and refuses an exact match) then post it.
   * Like "Add a task", no editor is required, so a global hotkey works.
   */
  private openCreateModal(prefix: "#" | "@") {
    if (!this.api.configured) {
      new Notice(t("command.not-configured"));
      return;
    }
    new NameModal(this.app, {
      title: t(prefix === "#" ? "command.create-project" : "command.create-label"),
      placeholder: t(prefix === "#" ? "create-project.placeholder" : "create-label.placeholder"),
      existing: () => listNames(this.sync, prefix),
      onSubmit: async (name) => (await createTokenEntity(this.sync, prefix, name)) !== null,
    }).open();
  }

  /**
   * Builds a SyncEngine wired to the persisted cursor/generation/deviceId
   * and persisting sync-state changes back to settings (debounced).
   */
  private createSyncEngine(): SyncEngine {
    const engine = new SyncEngine(this.api, {
      pollInterval: this.settings.pollInterval * 1000,
      initialCursor: this.settings.syncCursor,
      initialGeneration: this.settings.syncGeneration,
      deviceId: this.settings.deviceId,
      initialCache: this.settings.cache ?? null,
      initialOutbox: this.settings.outbox ?? [],
      onOutboxChange: (items) => {
        // Same guard as the cache: a disconnected plugin must not write
        // back an outbox captured before the credentials were cleared.
        if (!this.api.configured) return;
        this.settings.outbox = items;
        this.saveSettingsDebounced();
        // The settings tab shows the queue length: redraw it while it is on
        // screen (a queued creation or a replay changes the number).
        if (this.settingsTab?.containerEl.isConnected) this.settingsTab.update();
      },
      onOutboxError: (op, msg, title) => {
        // One op of the queue was refused for good (400, 404…) and dropped:
        // the title comes from the engine (a delete has none in its payload).
        new Notice(tf("outbox-dropped")(title, msg));
      },
      onOutboxSent: (count) => {
        new Notice(tf("outbox-flushed")(count));
      },
      onSyncStateChange: (state) => {
        this.settings.syncCursor = state.cursor;
        this.settings.syncGeneration = state.generation;
        this.settings.deviceId = engine.persistentDeviceId;
        this.saveSettingsDebounced();
      },
      onCacheChange: () => {
        // Snapshot the current data into settings. Persisted debounced —
        // bursts of ops (initial load) coalesce into one write.
        if (!this.cacheSaveTimer) this.cacheSaveTimer = window.setTimeout(() => {
          this.cacheSaveTimer = null;
          const snap = engine.snapshot();
          // Guard: never overwrite a non-empty cache with an empty snapshot
          // (e.g. a generation-bump initialLoad against a emptied project).
          // The network state stays authoritative in memory either way.
          const hasData = snap.tasks.length > 0 || snap.projects.length > 0;
          const hadData = (this.settings.cache?.tasks.length ?? 0) > 0
            || (this.settings.cache?.projects.length ?? 0) > 0;
          if (!hasData && hadData) return;
          this.settings.cache = snap;
          this.saveSettingsDebounced();
        }, 2000);
      },
    });
    return engine;
  }

  async restartSync() {
    this.sync.stop();
    this.started = false;
    this.api.updateCredentials(this.settings.serverUrl, this.resolveToken());
    this.sync = this.createSyncEngine();
    // Blocks rendered before the rebuild are still subscribed to the old
    // engine: hand them the new one (they re-render).
    for (const renderer of this.renderers) renderer.setEngine(this.sync);
    if (this.api.configured) {
      await this.startSync();
    }
  }

  async disconnect() {
    this.sync.stop();
    this.started = false;
    // Credentials first: saveSettings() flushes a pending cache snapshot and
    // skips it only once the API is no longer configured — otherwise the
    // cache we are about to delete would be written back.
    this.api.updateCredentials("", "");
    if (this.cacheSaveTimer) {
      window.clearTimeout(this.cacheSaveTimer);
      this.cacheSaveTimer = null;
    }
    this.settings.serverUrl = "";
    this.settings.apiToken = "";
    this.settings.connectedUser = null;
    this.settings.connectedVersion = null;
    this.settings.syncCursor = 0;
    this.settings.syncGeneration = null;
    this.settings.deviceId = null;
    this.settings.cache = null;
    this.settings.outbox = [];
    await this.saveSettings();
  }

  /**
   * API token value. The setting holds a keychain secret *name* (Obsidian's
   * secret field) — read the value back from SecretStorage; installs created
   * before that field still store the raw token (fallback inside).
   */
  resolveToken(): string {
    return resolveApiToken(this.app.secretStorage, this.settings.apiToken);
  }

  serverBaseUrl(): string {
    let url = this.settings.serverUrl.trim();
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = "https://" + url;
    }
    return url.replace(/\/+$/, "");
  }

  private async createTask(
    title: string,
    defaults: { projectId: string | null; due: DueDate | null; sourcePath?: string },
    labels?: string[],
    priority?: number | null,
  ): Promise<Task | null> {
    try {
      const payload: Partial<Task> & { title: string } = { title };
      if (defaults.projectId) payload.project_id = defaults.projectId;
      if (defaults.due) payload.due = defaults.due;
      if (labels && labels.length > 0) payload.labels = labels;
      if (priority != null) payload.priority = priority;
      if (defaults.sourcePath) {
        const vaultName = this.app.vault.getName();
        payload.origin = {
          kind: "obsidian",
          id: defaults.sourcePath,
          url: `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(defaults.sourcePath)}`,
        };
      }
      const task = await this.sync.pushCreateTask(payload);
      // A queued task (offline) has no server id yet: say so instead of
      // claiming it was created.
      new Notice(task.pending ? tf("task-queued")(task.title) : tf("task-created")(task.title));
      return task;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      noticeForError(msg, tf("create-failed")(msg));
      return null;
    }
  }

  async loadSettings() {
    const saved = (await this.loadData()) as
      | (Partial<PluginSettings> & Record<string, unknown>)
      | null;
    if (saved) {
      // Before the "Refresh interval" setting, polling had two internal keys
      // (connected/disconnected). Drop them so data.json stays clean.
      delete saved.pollIntervalConnected;
      delete saved.pollIntervalDisconnected;
    }
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
    // A corrupted outbox in data.json must not break startup: keep only the
    // entries a replay can use (the engine normalizes again on its side).
    this.settings.outbox = normalizeOutbox(this.settings.outbox);
  }

  /**
   * Debounced save for text inputs: onChange fires on every keystroke, and
   * writing data.json to disk per character is wasteful. Coalesces bursts
   * of edits into a single write. The timer is flushed by saveSettings()
   * (used by all non-debounced paths: connect, disconnect…).
   */
  private settingsSaveTimer: number | null = null;

  /** Debounced cache-snapshot timer (see createSyncEngine's onCacheChange). */
  private cacheSaveTimer: number | null = null;

  saveSettingsDebounced(): void {
    if (this.settingsSaveTimer) window.clearTimeout(this.settingsSaveTimer);
    this.settingsSaveTimer = window.setTimeout(() => {
      this.settingsSaveTimer = null;
      void this.saveSettings();
    }, 400);
  }

  async saveSettings() {
    if (this.cacheSaveTimer) {
      window.clearTimeout(this.cacheSaveTimer);
      this.cacheSaveTimer = null;
      // Flush a pending cache snapshot synchronously so disconnect()/unload
      // don't lose the latest state.
      const snap = this.sync?.snapshot?.();
      if (snap && this.api.configured) {
        const hasData = snap.tasks.length > 0 || snap.projects.length > 0;
        const hadData = (this.settings.cache?.tasks.length ?? 0) > 0
          || (this.settings.cache?.projects.length ?? 0) > 0;
        if (hasData || !hadData) this.settings.cache = snap;
      }
    }
    await this.saveData(this.settings);
  }
}

class OpenTodoSettingsTab extends PluginSettingTab {
  plugin: OpenTodoShortcodesPlugin;

  constructor(app: App, plugin: OpenTodoShortcodesPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /**
   * Declarative settings (Obsidian 1.13+, our minAppVersion): makes the
   * connection settings searchable in the settings dialog. Action rows
   * (connect/disconnect) and the credits section use `render` definitions.
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    const connected = this.plugin.api.configured && this.plugin.settings.connectedUser;

    // Connection fields are omitted entirely (not `visible: () => false`)
    // when connected: hidden rows stay in the DOM and shift the first
    // visible row off :first-child, which makes Obsidian draw a divider
    // right under the card title.
    const definitions: SettingDefinitionItem[] = [];

    if (!connected) {
      definitions.push(
        {
          name: t("settings.server-url"),
          desc: t("settings.server-url-desc"),
          control: {
            type: "text",
            key: "serverUrl",
            placeholder: "todo.example.com",
            defaultValue: "",
          },
        },
        {
          name: t("settings.api-token"),
          desc: t("settings.api-token-desc"),
          control: {
            type: "secret",
            key: "apiToken",
            defaultValue: "",
          },
        },
      );
    }

    if (connected) {
      const serverUrl = this.plugin.serverBaseUrl();
      const user = this.plugin.settings.connectedUser ?? "";
      // Clean up historical "vv" entries persisted before the prefix fix.
      const version = (this.plugin.settings.connectedVersion ?? "")
        .replace(/^v{2,}/, "v");
      definitions.push({
        name: t("settings.connected"),
        desc: tf("settings.connected-desc")(serverUrl, user, version),
        render: (setting) => {
          setting.addButton((btn) =>
            btn
              .setButtonText(t("settings.disconnect-btn"))
              .setDestructive()
              .onClick(async () => {
                await this.plugin.disconnect();
                this.update();
              }),
          );
          this.scheduleCredits();
        },
      });

      // Creations still waiting to be sent (left over from an offline
      // session): the count, and a button that forces a sync exchange - which
      // replays the queue. The row is always declared and shown only while the
      // queue is not empty: the framework evaluates `visible` on each render,
      // while `name` is a fixed string - so the count is written at render
      // time (a name built here would freeze the number until the tab is
      // rebuilt, which is how it showed "1" for two queued tasks).
      definitions.push({
        name: t("settings.queue-heading"),
        desc: t("settings.queue-pending-desc"),
        visible: () => this.plugin.sync.pendingCount > 0,
        render: (setting) => {
          setting.setName(tf("settings.queue-pending")(this.plugin.sync.pendingCount));
          setting.addButton((btn) =>
            btn.setButtonText(t("settings.send-now")).onClick(async () => {
              await this.plugin.sync.refresh();
              this.update();
            }),
          );
        },
      });

      // The display options live in their own group (own card, own heading),
      // separate from the connection details above.
      definitions.push({
        type: "group",
        heading: t("settings.display-heading"),
        items: [
          {
            name: t("settings.allow-edit"),
            desc: t("settings.allow-edit-desc"),
            control: { type: "toggle", key: "allowEdit", defaultValue: true },
          },
          {
            name: t("settings.inline-edit"),
            desc: t("settings.inline-edit-desc"),
            control: { type: "toggle", key: "inlineEdit", defaultValue: true },
          },
          {
            name: t("settings.allow-create"),
            desc: t("settings.allow-create-desc"),
            control: { type: "toggle", key: "allowCreate", defaultValue: true },
          },
          {
            name: t("settings.show-meta"),
            desc: t("settings.show-meta-desc"),
            control: { type: "toggle", key: "showMeta", defaultValue: true },
          },
          {
            name: t("settings.ribbon-icon"),
            desc: t("settings.ribbon-icon-desc"),
            control: { type: "toggle", key: "ribbonIcon", defaultValue: true },
          },
          {
            name: t("settings.poll-interval"),
            desc: t("settings.poll-interval-desc"),
            control: {
              type: "number",
              key: "pollInterval",
              min: 10,
              defaultValue: DEFAULT_SETTINGS.pollInterval,
            },
          },
        ],
      });
    } else {
      definitions.push({
        name: t("settings.connect"),
        desc: t("settings.connect-desc"),
        render: (setting) => {
          setting.addButton((btn) =>
            btn.setButtonText(t("settings.connect-btn")).onClick(async () => {
              await this.connect();
            }),
          );
          this.scheduleCredits();
        },
      });
    }

    return definitions;
  }

  /**
   * Credits live outside the framework-built settings card, at the bottom
   * of the tab page (like other plugins' credits). The declarative
   * framework wipes containerEl during its render pass, so appending must
   * wait until after that pass — hence the deferred timeout. Any previous
   * credits block is removed first (update() can re-render several times
   * in a row), and the pending callback is dropped when the tab closes.
   */
  private creditsHandle: number | null = null;

  private scheduleCredits(): void {
    if (this.creditsHandle !== null) return;
    this.creditsHandle = window.setTimeout(() => {
      this.creditsHandle = null;
      this.containerEl.querySelectorAll(".opentodo-credits")
        .forEach((el) => el.remove());
      this.displayCredits(this.containerEl);
    }, 0);
  }

  override hide(): void {
    if (this.creditsHandle !== null) {
      window.clearTimeout(this.creditsHandle);
      this.creditsHandle = null;
    }
  }

  /** Wire the declarative controls to plugin.settings (framework contract). */
  override getControlValue(key: string): unknown {
    return this.plugin.settings[key as keyof PluginSettings];
  }

  override setControlValue(key: string, value: unknown): void {
    if (key === "pollInterval") {
      const seconds = Math.max(10, Number(value) || DEFAULT_SETTINGS.pollInterval);
      this.plugin.settings.pollInterval = seconds;
      this.plugin.sync.setPollInterval(seconds * 1000);
    } else {
      (this.plugin.settings as unknown as Record<string, unknown>)[key] = value;
      if (
        key === "allowEdit"
        || key === "inlineEdit"
        || key === "allowCreate"
        || key === "showMeta"
      ) {
        // Redraw the open blocks so the change is visible right away.
        this.plugin.sync.refreshViews();
      }
      if (key === "ribbonIcon") this.plugin.syncRibbonIcon();
    }
    this.plugin.saveSettingsDebounced();
  }

  /** Test the credentials and start syncing (Connect button). */
  private async connect() {
    const serverUrl = this.plugin.settings.serverUrl;
    const token = this.plugin.resolveToken();
    // Test on a throwaway client: applying the credentials first would leave
    // the live client, and the poll running against it, on an address or a
    // token that was just refused (the old ones being gone from the settings
    // already, since the fields save as you type). restartSync() applies them
    // once the test has passed.
    const probe = new OpenTodoAPI(serverUrl, token);
    try {
      const [health, me] = await Promise.all([probe.healthz(), probe.me()]);
      const meUser = me.user as Record<string, unknown> | undefined;
      const userName = (meUser?.name as string | undefined)
        ?? (meUser?.email as string | undefined)
        ?? "?";
      this.plugin.settings.connectedUser = userName;
      // Some server versions already carry the "v" prefix — don't double it.
      const rawVersion = String(health.version);
      this.plugin.settings.connectedVersion = rawVersion.startsWith("v")
        ? rawVersion
        : `v${rawVersion}`;
      await this.plugin.saveSettings();

      new Notice(tf("connected")(health.version));
      await this.plugin.restartSync();
      this.update();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      new Notice(tf("connect-failed")(msg));
    }
  }

  /** Credits: plugin info + support links, rendered into the given element. */
  private displayCredits(host: HTMLElement) {
    // No separator: the framework's settings card already ends with its
    // own bottom border, which separates the rows from the credits.
    const info = host.createDiv({ cls: "opentodo-credits" });

    const link = (href: string, text: string, external = true) => {
      const a = info.createEl("a", { text });
      a.href = href;
      if (external) {
        a.target = "_blank";
        a.rel = "noopener";
      }
      return a;
    };

    // Links are applied directly on the sentence text, not next to it.
    // Line 1: "OpenTodo Shortcodes [repo] <made-by> Andrei Bocan [author]"
    const line1 = info.createDiv({ cls: "opentodo-credits-line" });
    line1.appendChild(link(REPO_URL, "OpenTodo Shortcodes"));
    line1.appendText(tf("credits.made-by")());
    line1.appendChild(link("https://bocan.work/", "Andrei Bocan"));

    // `?template=` opens the GitHub issue form directly (the file name of the
    // form in .github/ISSUE_TEMPLATE, extension included).
    const line2 = info.createDiv({ cls: "opentodo-credits-line" });
    const bug = tf("credits.report-bug")();
    line2.appendText(bug.before);
    line2.appendChild(link(`${REPO_URL}/issues/new?template=bug_report.yml`, bug.linkText));
    line2.appendText(bug.after);
    const feat = tf("credits.request-feature")();
    line2.appendText(feat.before);
    line2.appendChild(link(`${REPO_URL}/issues/new?template=feature_request.yml`, feat.linkText));
    line2.appendText(feat.after);

    // A plain yellow button-shaped link: no remote badge image, so the
    // settings page makes no request outside the user's own server (the
    // shields.io image was the plugin's only third-party request).
    const coffee = info.createDiv({ cls: "opentodo-credits-coffee" });
    const coffeeBtn = link("https://buymeacoffee.com/gstltfbrk", "☕ Buy Me a Coffee");
    coffeeBtn.addClass("opentodo-coffee-btn");
    coffee.appendChild(coffeeBtn);
  }
}
