import { App, Notice, PluginSettingTab } from "obsidian";
import type { SettingDefinitionItem } from "obsidian";
import type { PluginSettings } from "./types";
import { DEFAULT_SETTINGS } from "./types";
import { OpenTodoAPI } from "./api";
import { t, tf } from "./i18n";
import { errorMessage } from "./neterror";
import type OpenTodoShortcodesPlugin from "./main";

/**
 * The settings tab: connection (server URL, token, connect / disconnect),
 * the queue row, the display options and the credits. Its own module so
 * main.ts keeps only the plugin lifecycle and its commands (R18).
 */

/** Repository URL, used by the credits links. */
const REPO_URL = "https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes";

/**
 * Whether the credentials can drive the sync. `POST /api/v1/sync` answers
 * 403 insufficient_scope to a token whose scope is `read` (or `agent`, which
 * is a read token with a marker): connecting would succeed and the sync would
 * fail in silence. `auth` is absent before token scopes existed: accepted.
 */
export function tokenCanSync(me: Record<string, unknown>): boolean {
  const auth = me.auth as Record<string, unknown> | undefined;
  const scope = typeof auth?.scope === "string" ? auth.scope : null;
  return scope !== "read" && scope !== "agent";
}

/**
 * `connectedVersion` from the version the server reported: "v1.32.0",
 * unchanged when the prefix is already there, and null when it is empty (the
 * public /healthz answers no version, and it used to be stored as a lone "v").
 */
export function versionLabel(raw: unknown): string | null {
  const text = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
  if (!text) return null;
  return text.startsWith("v") ? text : `v${text}`;
}

/**
 * Wipe the credentials a refused Connect had already put on disk. The fields
 * save as you type, so a read-only token was written into data.json before
 * `connect()` could refuse it, and the next launch would start syncing with
 * it (403 on every poll). Called with the plugin's settings.
 */
export function clearRefusedCredentials(settings: PluginSettings): void {
  settings.serverUrl = "";
  settings.apiToken = "";
  settings.connectedUser = null;
  settings.connectedVersion = null;
}

/**
 * Whether a Connect probe's answer still describes the fields on screen.
 * False when the user edited the server URL or the token while the two
 * requests were out, or clicked Connect again on other credentials: applying
 * that answer would show the name and the version of one account and start
 * the engine on another, never tested together (B80).
 */
export function probeIsCurrent(
  probed: { serverUrl: string; token: string },
  current: { serverUrl: string; token: string },
): boolean {
  return probed.serverUrl === current.serverUrl && probed.token === current.token;
}

export class OpenTodoSettingsTab extends PluginSettingTab {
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
   * wait until after that pass: hence the deferred timeout. Any previous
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
      // Two Connect clicks, or a field edited while the requests were out:
      // this answer describes credentials that are no longer the ones on
      // screen. Nothing is applied (a name and a version for one account, an
      // engine started on another, neither tested together), and the next
      // click tests the fields as they stand (B80).
      if (
        !probeIsCurrent(
          { serverUrl, token },
          { serverUrl: this.plugin.settings.serverUrl, token: this.plugin.resolveToken() },
        )
      ) {
        console.warn(
          "[opentodo-shortcodes] connect: the connection fields changed during the test, not connecting",
        );
        return;
      }
      // A read-only token reads everything and is refused on the sync route:
      // said here instead of a sync that fails in silence on every poll. The
      // fields already saved it as it was typed, so clear it: nothing is
      // kept, and the next launch does not sync with a refused token.
      if (!tokenCanSync(me)) {
        new Notice(t("connect-read-token"));
        clearRefusedCredentials(this.plugin.settings);
        await this.plugin.saveSettings();
        this.update();
        return;
      }
      const meUser = me.user as Record<string, unknown> | undefined;
      const userName = (meUser?.name as string | undefined)
        ?? (meUser?.email as string | undefined)
        ?? "?";
      this.plugin.settings.connectedUser = userName;
      const version = versionLabel(health.version);
      this.plugin.settings.connectedVersion = version;
      await this.plugin.saveSettings();

      new Notice(version ? tf("connected")(version) : t("settings.connected"));
      // Exactly the credentials that were tested, not the settings re-read:
      // an edit made during the probe would start the engine on them.
      await this.plugin.restartSync({ serverUrl, token });
      this.update();
    } catch (e: unknown) {
      new Notice(tf("connect-failed")(errorMessage(e)));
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
