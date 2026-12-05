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
      onSyncStateChange: (state) => {
        this.settings.syncCursor = state.cursor;
        this.settings.syncGeneration = state.generation;
        this.settings.deviceId = engine.persistentDeviceId;
        this.saveSettingsDebounced();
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

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /**
   * Debounced save for text inputs: onChange fires on every keystroke, and
   * writing data.json to disk per character is wasteful. Coalesces bursts
   * of edits into a single write. The timer is flushed by saveSettings()
   * (used by all non-debounced paths: connect, disconnect…).
   */
  private settingsSaveTimer: ReturnType<typeof setTimeout> | null = null;

  saveSettingsDebounced(): void {
    if (this.settingsSaveTimer) clearTimeout(this.settingsSaveTimer);
    this.settingsSaveTimer = setTimeout(() => {
      this.settingsSaveTimer = null;
      void this.saveSettings();
    }, 400);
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
  }

  private displayConnectedState(containerEl: HTMLElement) {
    const serverUrl = this.plugin.serverBaseUrl();
    const user = this.plugin.settings.connectedUser ?? "";
    const version = this.plugin.settings.connectedVersion ?? "";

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

    new Setting(containerEl)
      .setName(t("settings.default-project"))
      .setDesc(t("settings.default-project-desc"))
      .addText((text) =>
        text
          .setPlaceholder("Inbox")
          .setValue(this.plugin.settings.defaultProjectId ?? "")
          .onChange(async (value) => {
            this.plugin.settings.defaultProjectId = value || null;
            this.plugin.saveSettingsDebounced();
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
            this.plugin.settings.connectedVersion = `v${health.version}`;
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
