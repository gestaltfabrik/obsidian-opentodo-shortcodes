import { Plugin, Notice, normalizePath } from "obsidian";
import type { PluginSettings, PluginState, Task, DueDate, SyncCache } from "./types";
import { DEFAULT_SETTINGS, DEFAULT_STATE } from "./types";
import { splitPluginData } from "./pluginstate";
import { PluginPersistence } from "./persistence";
import { OpenTodoAPI } from "./api";
import { SyncEngine } from "./sync";
import { ShortcodeRenderer } from "./renderer";
import { BlockBuilderModal } from "./blockbuilder";
import { QuickAddModal } from "./quickaddmodal";
import { promptCreateToken } from "./tokencreate";
import { OpenTodoSettingsTab } from "./settings-tab";
import { t, tf, setLocale } from "./i18n";
import { noticeForFailure } from "./notices";
import { errorMessage } from "./neterror";
import { resolveApiToken } from "./secrets";
import { normalizeServerUrl } from "./serverurl";

export default class OpenTodoShortcodesPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  /** Sync cursor, disk cache and outbox: state.json, not data.json. */
  state: PluginState = { ...DEFAULT_STATE, outbox: [] };
  api!: OpenTodoAPI;
  sync!: SyncEngine;
  private persistence!: PluginPersistence;
  private started = false;
  private renderers = new Set<ShortcodeRenderer>();
  /** The settings tab, to refresh the queue row while it is on screen. */
  private settingsTab: OpenTodoSettingsTab | null = null;

  async onload() {
    this.persistence = this.createPersistence();
    await this.loadSettings();
    setLocale();

    this.api = new OpenTodoAPI(this.settings.serverUrl, this.resolveToken());
    this.sync = this.createSyncEngine();

    this.registerMarkdownCodeBlockProcessor("opentodo", (source, el, ctx) => {
      const renderer = new ShortcodeRenderer(
        el,
        source,
        this.sync,
        // A function, not the value: the block reads the address when a link
        // is built, so blocks already on screen follow a server change.
        () => this.serverBaseUrl(),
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
        // A function, not the value: connecting or disconnecting changes the
        // answer without rebuilding the block (B96).
        () => this.api.configured,
        // The "not connected" banner offers a link to the plugin's own
        // settings tab, where the address and the token are entered.
        () => this.openSettingsTab(),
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
          // A startup load that failed left `loaded` false: a plain refresh()
          // only runs a sync exchange, which leaves the error banner up and
          // the polling stopped. Retry, as the block's own refresh button
          // does.
          await (this.sync.loaded ? this.sync.refresh() : this.sync.retry());
        } catch { /* rendered state unchanged */ }
      },
    });

    this.addCommand({
      id: "insert-block",
      name: t("command.insert-block"),
      // Same wiring as the ribbon: the editor is read when Insert is clicked,
      // not when the command runs (a modal left open while the focus moved to
      // another note used to insert into the note it was opened from).
      callback: () => this.openBlockBuilder(),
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

    if (this.api.configured) void this.startSync();

    // If the server was unreachable at startup, retry when the app regains
    // focus (covers laptop sleep / network loss scenarios). Registered even
    // when not connected: a connection made later gets it too, and the guard
    // inside keeps it inert (as the `online` listener below).
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
      if (!this.started && this.api.configured && this.sync.loadErrorFromStartup) {
        void this.startSync();
      } else if (!this.started && this.sync.loaded && !this.sync.loadError) {
        // Retry succeeded earlier — mark as started so we don't re-run
        // the initial load on every focus change.
        this.started = true;
      }
    }));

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
    // Flush what is still waiting in the debounced writes: a creation queued
    // in the outbox or a cache snapshot made just before quitting must not be
    // lost with the timer.
    void this.persistence.saveState();
    void this.saveSettings();
  }

  private async startSync() {
    if (this.started) return;
    this.started = true;
    try {
      await this.sync.start();
    } catch (e: unknown) {
      new Notice(tf("sync-failed")(errorMessage(e)));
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
    promptCreateToken(this.app, this.sync, prefix);
  }

  /**
   * Builds a SyncEngine wired to the persisted cursor/generation/deviceId
   * and persisting sync-state changes back to state.json (debounced).
   */
  private createSyncEngine(): SyncEngine {
    // The callbacks below write the plugin's own state (outbox, cursor,
    // cache). An engine that was replaced - a disconnection, a reconnection to
    // another account - can still receive the answer to a request it sent
    // before: nothing it reports may land in the account we are connected to
    // now, or an old queue would be replayed and an old cursor stored for the
    // new server (B73). `this.sync` only ever points at the live engine.
    //
    // Assigned once the constructor returns, and the constructor calls none of
    // these callbacks (the queue notifies on mutation only).
    const engine: SyncEngine = new SyncEngine(this.api, {
      pollInterval: this.settings.pollInterval * 1000,
      initialCursor: this.state.syncCursor,
      initialGeneration: this.state.syncGeneration,
      deviceId: this.state.deviceId,
      initialCache: this.state.cache ?? null,
      initialOutbox: this.state.outbox ?? [],
      onOutboxChange: (items) => {
        if (this.sync !== engine) return;
        // Same guard as the cache: a disconnected plugin must not write
        // back an outbox captured before the credentials were cleared.
        if (!this.api.configured) return;
        this.state.outbox = items;
        this.persistence.scheduleState();
        // The settings tab shows the queue length: redraw it while it is on
        // screen (a queued creation or a replay changes the number).
        if (this.settingsTab?.containerEl.isConnected) this.settingsTab.update();
      },
      onOutboxError: (op, msg, title) => {
        if (this.sync !== engine) return;
        // One op of the queue was refused for good (400, 404…) and dropped:
        // the title comes from the engine (a delete has none in its payload).
        new Notice(tf("outbox-dropped")(title, msg));
      },
      onOutboxSent: (count) => {
        if (this.sync !== engine) return;
        new Notice(tf("outbox-flushed")(count));
      },
      onSyncStateChange: (state) => {
        if (this.sync !== engine) return;
        // An exchange that left before the disconnection can still answer:
        // its cursor belongs to an account we are no longer connected to.
        if (!this.api.configured) return;
        this.state.syncCursor = state.cursor;
        this.state.syncGeneration = state.generation;
        this.state.deviceId = engine.persistentDeviceId;
        this.persistence.scheduleState();
      },
      onCacheChange: () => {
        if (this.sync !== engine) return;
        // Same guard as the outbox: a cache snapshot arriving after the
        // disconnection must not be written into the state on disk.
        if (!this.api.configured) return;
        // Snapshot the current data into the state. Persisted debounced:
        // bursts of ops (initial load) coalesce into one write (see
        // PluginPersistence.scheduleCacheSnapshot).
        this.persistence.scheduleCacheSnapshot();
      },
    });
    return engine;
  }

  /**
   * The two files (data.json and state.json), handed to PluginPersistence with
   * the current settings, state and cache snapshot.
   */
  private createPersistence(): PluginPersistence {
    return new PluginPersistence(
      {
        // state.json lives next to data.json, in the plugin's own folder:
        // Obsidian's saveData()/loadData() only ever handle data.json.
        statePath: () => {
          const dir = this.manifest.dir;
          return dir ? normalizePath(`${dir}/state.json`) : null;
        },
        writeData: (payload) => this.saveData(payload),
        readText: async (path) => {
          const adapter = this.app.vault.adapter;
          return (await adapter.exists(path)) ? adapter.read(path) : null;
        },
        writeText: (path, text) => this.app.vault.adapter.write(path, text),
        rename: (from, to) => this.app.vault.adapter.rename(from, to),
      },
      {
        settings: () => this.settings,
        state: () => this.state,
        snapshot: () => this.cacheSnapshot(),
      },
    );
  }

  /**
   * Snapshot of the synced data to fold into the cache, or null when the
   * credentials are cleared: nothing must be written back to an account we
   * just left. Only called while a cache snapshot is pending, i.e. after the
   * engine was created.
   */
  private cacheSnapshot(): { cache: SyncCache; authoritative: boolean } | null {
    // Both members are only assigned once onload() is past loadSettings(), and
    // this is only reached while a cache snapshot is pending (an engine has
    // published one), but the guards keep it safe if that ever changes.
    if (!this.api?.configured) return null;
    const sync: SyncEngine | undefined = this.sync;
    if (!sync) return null;
    return { cache: sync.snapshot(), authoritative: sync.loaded };
  }

  /**
   * Blocks rendered before an engine was rebuilt are still subscribed to the
   * old one: hand them the new engine (they re-render with it).
   */
  private rebindRenderers() {
    for (const renderer of this.renderers) renderer.setEngine(this.sync);
  }

  /**
   * Restart the engine on the credentials Connect just validated. They are
   * passed in rather than re-read from the settings: the fields may have been
   * edited while the two probe requests were out, and the engine would then
   * start on credentials nobody tested (B80). Without them the settings are
   * used as they stand.
   */
  async restartSync(credentials?: { serverUrl: string; token: string }) {
    this.sync.stop();
    this.started = false;
    this.api.updateCredentials(
      credentials?.serverUrl ?? this.settings.serverUrl,
      credentials?.token ?? this.resolveToken(),
    );
    this.sync = this.createSyncEngine();
    this.rebindRenderers();
    if (this.api.configured) {
      await this.startSync();
    }
  }

  async disconnect() {
    this.sync.stop();
    this.started = false;
    // Credentials first: the pending cache snapshot must not be written back
    // (saveState() skips it once the API is no longer configured).
    this.api.updateCredentials("", "");
    this.persistence.cancelPending();
    this.settings.serverUrl = "";
    this.settings.apiToken = "";
    this.settings.connectedUser = null;
    this.settings.connectedVersion = null;
    this.state = { ...DEFAULT_STATE, outbox: [] };
    // A fresh engine, on empty credentials: the blocks must not keep showing
    // the tasks (and the quick-add field) of the account that was just
    // disconnected.
    this.sync = this.createSyncEngine();
    this.rebindRenderers();
    await this.persistence.saveState();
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
    return normalizeServerUrl(this.settings.serverUrl);
  }

  /**
   * Open Obsidian's settings dialog on this plugin's own tab (where the
   * server address and the token are entered). Called by the "not connected"
   * banner of the blocks.
   *
   * `app.setting` (the dialog behind Settings) is not in the public typings,
   * but it is what every plugin uses for this and has been stable for years.
   * The built-in `app:open-settings` command is the fallback (it opens the
   * dialog on the tab it last showed), and a Notice saying where to look is
   * the last resort: the link must never be a dead click.
   */
  openSettingsTab(): void {
    const setting = (this.app as unknown as {
      setting?: { open?: () => void; openTabById?: (id: string) => void };
    }).setting;
    if (typeof setting?.open === "function") {
      setting.open();
      // Without openTabById the dialog still opens: the user lands on the
      // tab it last showed and finds the plugin in the list.
      setting.openTabById?.(this.manifest.id);
      return;
    }
    const commands = (this.app as unknown as {
      commands?: { executeCommandById?: (id: string) => boolean };
    }).commands;
    if (commands?.executeCommandById?.("app:open-settings") === true) return;
    new Notice(t("not-connected"));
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
      noticeForFailure(e, "create-failed");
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
    // Settings from data.json, state from state.json. A corrupted outbox or
    // cache must not break startup: the shapes are checked by hand inside.
    const { settings, state, needsStateWrite } = splitPluginData(
      saved,
      await this.persistence.readState(),
    );
    this.settings = settings;
    this.state = state;
    // Upgrade or first run: write state.json now. Until it exists, data.json
    // keeps carrying the state (see dataJsonPayload), so nothing is lost if
    // this write fails.
    if (needsStateWrite) {
      await this.persistence.saveState();
    } else {
      // The file on disk holds this state already: data.json drops its copy
      // and a save with no change does not rewrite state.json.
      this.persistence.markStateRead(this.state);
    }
  }

  /**
   * Debounced data.json write, for the settings tab controls: their onChange
   * fires on every keystroke (see PluginPersistence.scheduleSettings).
   */
  saveSettingsDebounced(): void {
    this.persistence.scheduleSettings();
  }

  /** data.json: the settings only (plus the state while state.json is missing). */
  saveSettings(): Promise<void> {
    return this.persistence.saveSettings();
  }
}
