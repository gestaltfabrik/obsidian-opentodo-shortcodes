import { Plugin, PluginSettingTab, Setting, Notice, App } from "obsidian";
import type { PluginSettings, Task, DueDate } from "./types";
import { DEFAULT_SETTINGS } from "./types";
import { OpenTodoAPI } from "./api";
import { SyncEngine } from "./sync";
import { ShortcodeRenderer } from "./renderer";
import { extractDefaults } from "./filter/defaults";

export default class OpenTodoShortcodesPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  api!: OpenTodoAPI;
  sync!: SyncEngine;
  private started = false;

  async onload() {
    await this.loadSettings();

    this.api = new OpenTodoAPI(this.settings.serverUrl, this.settings.apiToken);
    this.sync = new SyncEngine(this.api, {
      pollIntervalConnected: this.settings.pollIntervalConnected,
      pollIntervalDisconnected: this.settings.pollIntervalDisconnected,
    });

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
      new Notice(`OpenTodo Shortcodes : échec de connexion — ${msg}`);
      this.started = false;
    }
  }

  async restartSync() {
    this.sync.stop();
    this.started = false;
    this.api.updateCredentials(this.settings.serverUrl, this.settings.apiToken);
    this.sync = new SyncEngine(this.api, {
      pollIntervalConnected: this.settings.pollIntervalConnected,
      pollIntervalDisconnected: this.settings.pollIntervalDisconnected,
    });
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
      new Notice(`Tâche créée : ${task.title}`);
      return task;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      new Notice(`Échec de création : ${msg}`);
      return null;
    }
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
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
  }

  private displayConnectedState(containerEl: HTMLElement) {
    const serverUrl = this.plugin.serverBaseUrl();
    const user = this.plugin.settings.connectedUser ?? "";
    const version = this.plugin.settings.connectedVersion ?? "";

    const statusSetting = new Setting(containerEl)
      .setName("Connecté")
      .setDesc(
        `Connecté à ${serverUrl} en tant que ${user} · OpenTodo ${version}`,
      );
    statusSetting.descEl.addClass("opentodo-connected-status");

    new Setting(containerEl)
      .setName("Déconnexion")
      .setDesc("Le jeton, les projets et étiquettes en cache seront supprimés de cet appareil.")
      .addButton((btn) =>
        btn
          .setButtonText("Déconnecter")
          .setWarning()
          .onClick(async () => {
            await this.plugin.disconnect();
            this.display();
          }),
      );

    new Setting(containerEl)
      .setName("Projet par défaut")
      .setDesc("Projet pour les tâches créées sans filtre de projet (vide = Inbox)")
      .addText((text) =>
        text
          .setPlaceholder("Inbox")
          .setValue(this.plugin.settings.defaultProjectId ?? "")
          .onChange(async (value) => {
            this.plugin.settings.defaultProjectId = value || null;
            await this.plugin.saveSettings();
          }),
      );
  }

  private displayLoginForm(containerEl: HTMLElement) {
    new Setting(containerEl)
      .setName("Adresse du serveur")
      .setDesc("Votre serveur OpenTodo (ex. todo.example.com)")
      .addText((text) =>
        text
          .setPlaceholder("todo.example.com")
          .setValue(this.plugin.settings.serverUrl)
          .onChange(async (value) => {
            this.plugin.settings.serverUrl = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Jeton API")
      .setDesc("Jeton d'accès complet depuis Réglages → Intégrations → Jetons API")
      .addText((text) => {
        text
          .setPlaceholder("ot_…")
          .setValue(this.plugin.settings.apiToken)
          .onChange(async (value) => {
            this.plugin.settings.apiToken = value;
            await this.plugin.saveSettings();
          });
        text.inputEl.type = "password";
      });

    new Setting(containerEl)
      .setName("Connexion")
      .setDesc("Tester la connexion et lancer la synchronisation")
      .addButton((btn) =>
        btn.setButtonText("Connecter").onClick(async () => {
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
              ?? "Inconnu";
            this.plugin.settings.connectedUser = userName;
            this.plugin.settings.connectedVersion = `v${health.version}`;
            await this.plugin.saveSettings();

            new Notice(`Connecté à OpenTodo ${health.version}`);
            await this.plugin.restartSync();
            this.display();
          } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            new Notice(`Échec de connexion : ${msg}`);
          }
        }),
      );
  }
}
