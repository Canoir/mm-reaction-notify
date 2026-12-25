export const PLUGIN_ID = "com.vahedi.reaction-notify";
export const PREF_CATEGORY = `pp_${PLUGIN_ID}`;
export const STYLE_ELEMENT_ID = "mmrn-plugin-styles";

export const PREF_NAMES = Object.freeze({
  DELIVERY_MODE: "delivery_mode",
  SHOW_TOAST: "show_toast",
  MUTED_CHANNELS: "muted_channels",
  SHOW_SNIPPET: "show_snippet",
});

export const DELIVERY_MODES = Object.freeze({
  OFF: "off",
  IN_APP: "in_app",
  DM: "dm",
  BOTH: "both",
});

export const TOAST_MODES = Object.freeze({
  ON: "on",
  OFF: "off",
});

export const MUTED_MODES = Object.freeze({
  SKIP: "skip",
  NOTIFY: "notify",
});

export const SNIPPET_MODES = Object.freeze({
  SHOW: "show",
  HIDE: "hide",
});

export const WS_EVENT_NOTIFIED = `custom_${PLUGIN_ID}_reaction_notified`;
export const WS_EVENT_INBOX_UPDATED = `custom_${PLUGIN_ID}_inbox_updated`;

export const MAX_INBOX_ITEMS = 50;
export const MAX_VISIBLE_TOASTS = 2;
export const TOAST_AUTO_DISMISS_MS = 6000;
