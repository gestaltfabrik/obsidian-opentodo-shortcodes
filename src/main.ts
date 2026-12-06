import { Plugin, PluginSettingTab, Setting, Notice, App } from "obsidian";
import type { PluginSettings, Task, DueDate } from "./types";
import { DEFAULT_SETTINGS } from "./types";
import { OpenTodoAPI } from "./api";
import { SyncEngine } from "./sync";
import { ShortcodeRenderer } from "./renderer";
import { extractDefaults } from "./filter/defaults";
import { t, tf, setLocale } from "./i18n";

export default class OpenTodoShortcodesPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  api!: OpenTodoAPI;
  sync!: SyncEngine;
  private started = false;

  async onload() {
    await this.loadSettings();
    setLocale();

    this.api = new OpenTodoAPI(this.settings.serverUrl, this.settings.apiToken);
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
      );
      ctx.addChild(renderer);
    });

    this.addSettingTab(new OpenTodoSettingsTab(this.app, this));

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
        const snippet = "```opentodo\ndue = today\n```\n";
        editor.replaceSelection(snippet);
      },
    });

    if (this.api.configured) {
      this.startSync();
      // If the server was unreachable at startup, retry when the app
      // regains focus (covers laptop sleep / network loss scenarios).
      this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
        if (!this.started && this.api.configured && this.sync.loadErrorFromStartup) {
          this.startSync();
        } else if (!this.started && this.sync.loaded && !this.sync.loadError) {
          // Retry succeeded earlier — mark as started so we don't re-run
          // the initial load on every focus change.
          this.started = true;
        }
      }));
    }
  }

  onunload() {
    this.sync.stop();
    this.started = false;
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

  /**
   * Builds a SyncEngine wired to the persisted cursor/generation/deviceId
   * and persisting sync-state changes back to settings (debounced).
   */
  private createSyncEngine(): SyncEngine {
    const engine = new SyncEngine(this.api, {
      pollIntervalConnected: this.settings.pollIntervalConnected,
      pollIntervalDisconnected: this.settings.pollIntervalDisconnected,
      initialCursor: this.settings.syncCursor,
      initialGeneration: this.settings.syncGeneration,
      deviceId: this.settings.deviceId,
      initialCache: this.settings.cache ?? null,
      onSyncStateChange: (state) => {
        this.settings.syncCursor = state.cursor;
        this.settings.syncGeneration = state.generation;
        this.settings.deviceId = engine.persistentDeviceId;
        this.saveSettingsDebounced();
      },
      onCacheChange: () => {
        // Snapshot the current data into settings. Persisted debounced —
        // bursts of ops (initial load, SSE storms) coalesce into one write.
        if (!this.cacheSaveTimer) this.cacheSaveTimer = setTimeout(() => {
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
    this.api.updateCredentials(this.settings.serverUrl, this.settings.apiToken);
    this.sync = this.createSyncEngine();
    if (this.api.configured) {
      await this.startSync();
    }
  }

  async disconnect() {
    this.sync.stop();
    this.started = false;
    this.settings.serverUrl = "";
    this.settings.apiToken = "";
    this.settings.connectedUser = null;
    this.settings.connectedVersion = null;
    this.settings.syncCursor = 0;
    this.settings.syncGeneration = null;
    this.settings.deviceId = null;
    this.settings.cache = null;
    await this.saveSettings();
    this.api.updateCredentials("", "");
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
      new Notice(tf("task-created")(task.title));
      return task;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      new Notice(tf("create-failed")(msg));
      return null;
    }
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  /**
   * Debounced save for text inputs: onChange fires on every keystroke, and
   * writing data.json to disk per character is wasteful. Coalesces bursts
   * of edits into a single write. The timer is flushed by saveSettings()
   * (used by all non-debounced paths: connect, disconnect…).
   */
  private settingsSaveTimer: ReturnType<typeof setTimeout> | null = null;

  /** Debounced cache-snapshot timer (see createSyncEngine's onCacheChange). */
  private cacheSaveTimer: ReturnType<typeof setTimeout> | null = null;

  saveSettingsDebounced(): void {
    if (this.settingsSaveTimer) clearTimeout(this.settingsSaveTimer);
    this.settingsSaveTimer = setTimeout(() => {
      this.settingsSaveTimer = null;
      void this.saveSettings();
    }, 400);
  }

  async saveSettings() {
    if (this.cacheSaveTimer) {
      clearTimeout(this.cacheSaveTimer);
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

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const isConnected = this.plugin.api.configured && this.plugin.settings.connectedUser;

    if (isConnected) {
      this.displayConnectedState(containerEl);
    } else {
      this.displayLoginForm(containerEl);
    }

    this.displayCredits(containerEl);
  }

  /** Plugin info + support links, shown on both the login and connected screens. */
  private displayCredits(containerEl: HTMLElement) {
    const sep = containerEl.createDiv({ cls: "opentodo-credits-sep" });
    sep.style.cssText = "height:1px;background:var(--background-modifier-border);margin:24px 0 8px;";

    const info = containerEl.createDiv();
    info.style.cssText = "font-size:var(--font-ui-small);color:var(--text-muted);line-height:1.7;";

    const link = (href: string, text: string, external = true) => {
      const a = document.createElement("a");
      a.href = href;
      a.textContent = text;
      if (external) {
        a.target = "_blank";
        a.rel = "noopener";
      }
      return a;
    };

    // Links are applied directly on the sentence text, not next to it.
    // Line 1: "OpenTodo Shortcodes [repo] <made-by> Andrei Bocan [author]"
    const line1 = info.createDiv();
    line1.appendChild(link("https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes", "OpenTodo Shortcodes"));
    line1.appendText(tf("credits.made-by")());
    line1.appendChild(link("https://github.com/gestaltfabrik", "Andrei Bocan"));

    const line2 = info.createDiv();
    const bug = tf("credits.report-bug")();
    line2.appendText(bug.before);
    line2.appendChild(link("https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes/issues", bug.linkText));
    line2.appendText(bug.after);
    const feat = tf("credits.request-feature")();
    line2.appendText(feat.before);
    line2.appendChild(link("mailto:code@bocan.work", feat.linkText, false));
    line2.appendText(feat.after);

    // Same discreet badge as the README (static shields.io image)
    const coffee = info.createDiv();
    coffee.style.cssText = "margin-top:8px;";
    const coffeeLink = link("https://buymeacoffee.com/gstltfbrk", "");
    const img = document.createElement("img");
    img.src = "https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=flat&logo=buy-me-a-coffee&logoColor=black";
    img.alt = "Buy Me A Coffee";
    img.style.height = "20px";
    img.style.verticalAlign = "middle";
    coffeeLink.appendChild(img);
    coffee.appendChild(coffeeLink);
  }

  private displayConnectedState(containerEl: HTMLElement) {
    const serverUrl = this.plugin.serverBaseUrl();
    const user = this.plugin.settings.connectedUser ?? "";
    // Clean up historical "vv" entries persisted before the prefix fix.
    const version = (this.plugin.settings.connectedVersion ?? "")
      .replace(/^v{2,}/, "v");

    const statusSetting = new Setting(containerEl)
      .setName(t("settings.connected"))
      .setDesc(tf("settings.connected-desc")(serverUrl, user, version));
    statusSetting.descEl.addClass("opentodo-connected-status");

    new Setting(containerEl)
      .setName(t("settings.disconnect"))
      .setDesc(t("settings.disconnect-desc"))
      .addButton((btn) =>
        btn
          .setButtonText(t("settings.disconnect-btn"))
          .setWarning()
          .onClick(async () => {
            await this.plugin.disconnect();
            this.display();
          }),
      );
  }

  private displayLoginForm(containerEl: HTMLElement) {
    new Setting(containerEl)
      .setName(t("settings.server-url"))
      .setDesc(t("settings.server-url-desc"))
      .addText((text) =>
        text
          .setPlaceholder("todo.example.com")
          .setValue(this.plugin.settings.serverUrl)
          .onChange(async (value) => {
            this.plugin.settings.serverUrl = value;
            this.plugin.saveSettingsDebounced();
          }),
      );

    new Setting(containerEl)
      .setName(t("settings.api-token"))
      .setDesc(t("settings.api-token-desc"))
      .addText((text) => {
        text
          .setPlaceholder("ot_…")
          .setValue(this.plugin.settings.apiToken)
          .onChange(async (value) => {
            this.plugin.settings.apiToken = value;
            this.plugin.saveSettingsDebounced();
          });
        text.inputEl.type = "password";
      });

    new Setting(containerEl)
      .setName(t("settings.connect"))
      .setDesc(t("settings.connect-desc"))
      .addButton((btn) =>
        btn.setButtonText(t("settings.connect-btn")).onClick(async () => {
          this.plugin.api.updateCredentials(
            this.plugin.settings.serverUrl,
            this.plugin.settings.apiToken,
          );
          try {
            const [health, me] = await Promise.all([
              this.plugin.api.healthz(),
              this.plugin.api.me(),
            ]);
            const userName = (me.user as Record<string, unknown>)?.name as string
              ?? (me.user as Record<string, unknown>)?.email as string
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
            this.display();
          } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            new Notice(tf("connect-failed")(msg));
          }
        }),
      );
  }
}
