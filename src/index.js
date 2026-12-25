import { createApiClient, getBasePath } from "./api.js";
import {
  DELIVERY_MODES,
  MUTED_MODES,
  PLUGIN_ID,
  PREF_NAMES,
  SNIPPET_MODES,
  STYLE_ELEMENT_ID,
  TOAST_MODES,
  WS_EVENT_INBOX_UPDATED,
  WS_EVENT_NOTIFIED,
} from "./config.js";
import { createHeaderIcon } from "./header-icon.js";
import { detectDarkSurface } from "./preferences.js";
import { createRhsPanel } from "./rhs-panel.js";
import { ReactionInboxStore } from "./store.js";
import { createToastOverlay } from "./toast-overlay.js";

function injectStyles(cssText) {
  if (typeof document === "undefined" || !document.head) {
    return;
  }
  const existing = document.getElementById(STYLE_ELEMENT_ID);
  if (existing) {
    existing.textContent = cssText;
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = cssText;
  document.head.appendChild(style);
}

class ReactionNotifyPlugin {
  constructor() {
    this.inboxStore = null;
    this.store = null;
    this.unsubTheme = null;
    this.themeObserver = null;
    this.lastThemeSig = null;
  }

  syncThemePolarity() {
    if (typeof document === "undefined" || !document.documentElement) {
      return;
    }
    const state =
      this.store && typeof this.store.getState === "function" ? this.store.getState() : null;
    let computedBg = "";
    try {
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        computedBg = window.getComputedStyle(document.documentElement).getPropertyValue("--center-channel-bg").trim();
        if (!computedBg) {
          computedBg = window.getComputedStyle(document.body || document.documentElement).backgroundColor;
        }
      }
    } catch {
      computedBg = "";
    }
    const isDark = detectDarkSurface(state, computedBg);
    const sig = isDark ? "dark" : "light";
    if (sig !== this.lastThemeSig) {
      this.lastThemeSig = sig;
      document.documentElement.dataset.mmrnTheme = sig;
    }
  }

  initialize(registry, store) {
    this.store = store || null;
    const basePath = getBasePath();
    const getReduxState = () =>
      this.store && typeof this.store.getState === "function" ? this.store.getState() : null;

    injectStyles(__MMRN_CSS__);
    this.syncThemePolarity();

    if (this.store && typeof this.store.subscribe === "function") {
      this.unsubTheme = this.store.subscribe(() => this.syncThemePolarity());
    }
    if (typeof MutationObserver === "function" && typeof document !== "undefined" && document.documentElement) {
      this.themeObserver = new MutationObserver(() => this.syncThemePolarity());
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["style", "data-theme", "class"],
      });
    }

    const api = createApiClient();
    this.inboxStore = new ReactionInboxStore(api, getReduxState);

    if (typeof registry?.registerUserSettings === "function") {
      registry.registerUserSettings({
        id: PLUGIN_ID,
        uiName: "Reaction Notifications",
        sections: [
          {
            title: "Delivery Mode",
            onSubmit: () => this.inboxStore.loadInbox({ silent: true }),
            settings: [
              {
                name: PREF_NAMES.DELIVERY_MODE,
                title: "How to notify you when someone reacts to your message",
                type: "radio",
                default: DELIVERY_MODES.IN_APP,
                helpText:
                  "In-App Inbox & Toast is on by default. Switch to Bot DM or Both for desktop unread badges and mobile push notifications.",
                options: [
                  {
                    value: DELIVERY_MODES.IN_APP,
                    text: "In-App Inbox & Toast (Default)",
                    helpText: "Shows reactions inside the Reaction Notifications sidebar and optional live toast.",
                  },
                  {
                    value: DELIVERY_MODES.BOTH,
                    text: "Both (In-App + Bot DM)",
                    helpText: "Keeps the sidebar inbox and also sends burst-coalesced Reaction Notifier DMs with mobile push.",
                  },
                  {
                    value: DELIVERY_MODES.DM,
                    text: "Bot DM Only (Desktop & Mobile Push)",
                    helpText: "Only delivers notifications via Reaction Notifier DM.",
                  },
                  {
                    value: DELIVERY_MODES.OFF,
                    text: "Off",
                    helpText: "Pause all reaction notifications for your account.",
                  },
                ],
              },
            ],
          },
          {
            title: "In-App Toasts & Noise Controls",
            settings: [
              {
                name: PREF_NAMES.SHOW_TOAST,
                title: "Pop-up toast alerts",
                type: "radio",
                default: TOAST_MODES.ON,
                helpText: "Automatically suppressed when your status is Do Not Disturb or while viewing that channel.",
                options: [
                  { value: TOAST_MODES.ON, text: "Show brief clickable toast (Default)" },
                  { value: TOAST_MODES.OFF, text: "Silent (update inbox badge only)" },
                ],
              },
              {
                name: PREF_NAMES.MUTED_CHANNELS,
                title: "Muted channels",
                type: "radio",
                default: MUTED_MODES.SKIP,
                options: [
                  { value: MUTED_MODES.SKIP, text: "Skip muted channels (Default)" },
                  { value: MUTED_MODES.NOTIFY, text: "Notify even in muted channels" },
                ],
              },
              {
                name: PREF_NAMES.SHOW_SNIPPET,
                title: "Message preview text",
                type: "radio",
                default: SNIPPET_MODES.SHOW,
                helpText: "Controls whether a short snippet of your original message appears in reaction alerts and Bot DMs.",
                options: [
                  { value: SNIPPET_MODES.SHOW, text: "Show short preview (Default)" },
                  { value: SNIPPET_MODES.HIDE, text: "Hide message text (privacy mode)" },
                ],
              },
            ],
          },
        ],
      });
    }

    const RhsPanel = createRhsPanel({ inboxStore: this.inboxStore, getReduxState, basePath });
    const HeaderIcon = createHeaderIcon({ inboxStore: this.inboxStore });
    const ToastOverlay = createToastOverlay({ inboxStore: this.inboxStore, basePath });

    let toggleRHSPlugin = null;
    if (typeof registry?.registerRightHandSidebarComponent === "function") {
      const rhs = registry.registerRightHandSidebarComponent(RhsPanel, "Reaction Notifications");
      toggleRHSPlugin = rhs?.toggleRHSPlugin || null;
    }

    const onToggle = () => {
      if (toggleRHSPlugin && this.store && typeof this.store.dispatch === "function") {
        this.store.dispatch(toggleRHSPlugin);
      }
      this.inboxStore.loadInbox({ silent: true });
    };

    if (typeof registry?.registerAppBarComponent === "function") {
      registry.registerAppBarComponent(
        `${basePath}/plugins/${PLUGIN_ID}/public/app-bar-icon.svg`,
        onToggle,
        "Reaction Notifications",
      );
    }

    if (typeof registry?.registerChannelHeaderButtonAction === "function") {
      registry.registerChannelHeaderButtonAction(
        HeaderIcon,
        onToggle,
        "Reaction Notifications",
        "Reaction Notifications",
      );
    }

    if (typeof registry?.registerRootComponent === "function") {
      registry.registerRootComponent(ToastOverlay);
    }

    if (typeof registry?.registerWebSocketEventHandler === "function") {
      registry.registerWebSocketEventHandler(WS_EVENT_NOTIFIED, (msg) => {
        this.inboxStore.handleIncomingReaction(msg);
      });
      registry.registerWebSocketEventHandler(WS_EVENT_INBOX_UPDATED, (msg) => {
        this.inboxStore.handleInboxUpdated(msg);
      });
    }

    if (typeof registry?.registerReconnectHandler === "function") {
      registry.registerReconnectHandler(() => {
        this.inboxStore.loadInbox({ silent: true });
      });
    }

    if (typeof window !== "undefined") {
      window.__mmReactionNotifyPreview = {
        store: this.inboxStore,
        setState: (patch) => this.inboxStore.forcePreviewState(patch),
        pushEvent: (evt) => this.inboxStore.handleIncomingReaction(evt),
        updateEvent: (evt) => this.inboxStore.handleInboxUpdated(evt),
      };
    }

    this.inboxStore.loadInbox();
  }

  uninitialize() {
    if (typeof this.unsubTheme === "function") {
      this.unsubTheme();
      this.unsubTheme = null;
    }
    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }
    if (typeof document !== "undefined") {
      const style = document.getElementById(STYLE_ELEMENT_ID);
      if (style) {
        style.remove();
      }
      if (document.documentElement) {
        delete document.documentElement.dataset.mmrnUnread;
        delete document.documentElement.dataset.mmrnTheme;
      }
    }
    this.lastThemeSig = null;
    this.inboxStore = null;
  }
}

if (typeof window !== "undefined" && typeof window.registerPlugin === "function") {
  window.registerPlugin(PLUGIN_ID, new ReactionNotifyPlugin());
}
