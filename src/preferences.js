import {
  DELIVERY_MODES,
  MUTED_MODES,
  PREF_CATEGORY,
  PREF_NAMES,
  SNIPPET_MODES,
  TOAST_MODES,
} from "./config.js";

const VALID_DELIVERY = new Set(Object.values(DELIVERY_MODES));

export function readPrefValue(state, name) {
  const myPrefs = state?.entities?.preferences?.myPreferences;
  if (!myPrefs || typeof myPrefs !== "object") {
    return null;
  }
  const key = `${PREF_CATEGORY}--${name}`;
  const entry = myPrefs[key];
  if (entry && typeof entry.value === "string") {
    return entry.value;
  }
  return null;
}

export function resolvePreferences(state) {
  const rawDelivery = readPrefValue(state, PREF_NAMES.DELIVERY_MODE);
  const rawToast = readPrefValue(state, PREF_NAMES.SHOW_TOAST);
  const rawMuted = readPrefValue(state, PREF_NAMES.MUTED_CHANNELS);
  const rawSnippet = readPrefValue(state, PREF_NAMES.SHOW_SNIPPET);

  return {
    deliveryMode: VALID_DELIVERY.has(rawDelivery) ? rawDelivery : DELIVERY_MODES.IN_APP,
    showToast: rawToast === TOAST_MODES.OFF ? false : true,
    includeMuted: rawMuted === MUTED_MODES.NOTIFY ? true : false,
    showSnippet: rawSnippet === SNIPPET_MODES.HIDE ? false : true,
  };
}

export function isUserDoNotDisturb(state) {
  const currentUserId = state?.entities?.users?.currentUserId;
  if (!currentUserId) {
    return false;
  }
  const status = state?.entities?.users?.statuses?.[currentUserId];
  return status === "dnd";
}

export function getCurrentChannelId(state) {
  const id = state?.entities?.channels?.currentChannelId;
  return typeof id === "string" ? id : "";
}

export function shouldShowToastForEvent(item, state, options = {}) {
  if (!item || item.withdrawn) {
    return false;
  }
  const prefs = resolvePreferences(state);
  if (prefs.deliveryMode !== DELIVERY_MODES.IN_APP && prefs.deliveryMode !== DELIVERY_MODES.BOTH) {
    return false;
  }
  if (!prefs.showToast) {
    return false;
  }
  if (options.serverShowToast === false) {
    return false;
  }
  if (isUserDoNotDisturb(state)) {
    return false;
  }
  const currentChannelId = getCurrentChannelId(state);
  const isVisible = options.isVisible ?? (typeof document !== "undefined" ? document.visibilityState === "visible" : false);
  const hasFocus = options.hasFocus ?? (typeof document !== "undefined" && typeof document.hasFocus === "function" ? document.hasFocus() : false);
  if (isVisible && hasFocus && currentChannelId && currentChannelId === item.channel_id) {
    return false;
  }
  return true;
}

export function parseCssColorToRgb(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const s = raw.trim();
  if (!s) {
    return null;
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (hex3) {
    const h = hex3[1];
    return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
  }
  const hex6 = /^#([0-9a-f]{6})$/i.exec(s);
  if (hex6) {
    const h = hex6[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(s);
  if (rgb) {
    return [
      Math.min(255, parseInt(rgb[1], 10)),
      Math.min(255, parseInt(rgb[2], 10)),
      Math.min(255, parseInt(rgb[3], 10)),
    ];
  }
  return null;
}

export function computeRelativeLuminance(r, g, b) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function detectDarkSurface(reduxState, computedBg = "") {
  const direct = parseCssColorToRgb(computedBg);
  if (direct) {
    return computeRelativeLuminance(direct[0], direct[1], direct[2]) < 0.25;
  }
  const reduxBg = reduxState?.entities?.preferences?.myPreferences?.["theme--"]?.value;
  if (typeof reduxBg === "string" && reduxBg.startsWith("{")) {
    try {
      const parsed = JSON.parse(reduxBg);
      const fromTheme = parseCssColorToRgb(parsed?.centerChannelBg);
      if (fromTheme) {
        return computeRelativeLuminance(fromTheme[0], fromTheme[1], fromTheme[2]) < 0.25;
      }
    } catch {
      // Ignore malformed theme JSON.
    }
  }
  return false;
}

export function getGraphemeInitials(displayName) {
  const cleaned = String(displayName || "").replace(/^@+/, "").trim();
  if (!cleaned) {
    return "?";
  }
  const skippedSuffixes = new Set(["jr", "sr", "ii", "iii", "iv", "jr.", "sr."]);
  const words = cleaned.split(/\s+/).filter((w) => !skippedSuffixes.has(w.toLowerCase()));
  const target = words.length > 0 ? words : [cleaned];

  const firstGrapheme = (word) => {
    if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
      const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      for (const part of seg.segment(word)) {
        return part.segment;
      }
    }
    return Array.from(word)[0] || "";
  };

  if (target.length === 1) {
    const ch = firstGrapheme(target[0]);
    return ch.toUpperCase();
  }
  const first = firstGrapheme(target[0]);
  const last = firstGrapheme(target[target.length - 1]);
  return (first + last).toUpperCase();
}
