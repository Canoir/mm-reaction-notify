import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DELIVERY_MODES,
  PLUGIN_ID,
  PREF_CATEGORY,
  PREF_NAMES,
  WS_EVENT_INBOX_UPDATED,
  WS_EVENT_NOTIFIED,
} from "../src/config.js";
import {
  detectDarkSurface,
  getGraphemeInitials,
  isUserDoNotDisturb,
  resolvePreferences,
  shouldShowToastForEvent,
} from "../src/preferences.js";
import { formatRelativeTime, resolveEmojiDisplay } from "../src/emoji.js";
import { isSafeInternalPermalink, readCsrfToken, requestJson } from "../src/api.js";
import { ReactionInboxStore } from "../src/store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.7152 * b;
}

function contrastRatio(fg, bg) {
  const l1 = relLuminance(fg);
  const l2 = relLuminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

test("preference category fits Mattermost 32-character DB limit", () => {
  assert.equal(PREF_CATEGORY, `pp_${PLUGIN_ID}`);
  assert.ok(PREF_CATEGORY.length <= 32, `PREF_CATEGORY too long: ${PREF_CATEGORY.length}`);
  assert.equal(WS_EVENT_NOTIFIED, `custom_${PLUGIN_ID}_reaction_notified`);
  assert.equal(WS_EVENT_INBOX_UPDATED, `custom_${PLUGIN_ID}_inbox_updated`);
});

test("resolvePreferences defaults cleanly and rejects corrupt values", () => {
  const defaults = resolvePreferences(null);
  assert.deepEqual(defaults, {
    deliveryMode: DELIVERY_MODES.IN_APP,
    showToast: true,
    includeMuted: false,
    showSnippet: true,
  });

  const state = {
    entities: {
      preferences: {
        myPreferences: {
          [`${PREF_CATEGORY}--${PREF_NAMES.DELIVERY_MODE}`]: { value: "both" },
          [`${PREF_CATEGORY}--${PREF_NAMES.SHOW_TOAST}`]: { value: "off" },
          [`${PREF_CATEGORY}--${PREF_NAMES.MUTED_CHANNELS}`]: { value: "notify" },
          [`${PREF_CATEGORY}--${PREF_NAMES.SHOW_SNIPPET}`]: { value: "hide" },
        },
      },
    },
  };
  assert.deepEqual(resolvePreferences(state), {
    deliveryMode: DELIVERY_MODES.BOTH,
    showToast: false,
    includeMuted: true,
    showSnippet: false,
  });

  const corrupt = {
    entities: {
      preferences: {
        myPreferences: {
          [`${PREF_CATEGORY}--${PREF_NAMES.DELIVERY_MODE}`]: { value: "bogus" },
        },
      },
    },
  };
  assert.equal(resolvePreferences(corrupt).deliveryMode, DELIVERY_MODES.IN_APP);
});

test("shouldShowToastForEvent honors DND, delivery mode, toast pref, and active channel focus", () => {
  const item = { id: "1", channel_id: "ch-1", withdrawn: false };
  const baseState = {
    entities: {
      users: { currentUserId: "u1", statuses: { u1: "online" } },
      channels: { currentChannelId: "ch-2" },
      preferences: { myPreferences: {} },
    },
  };

  assert.equal(shouldShowToastForEvent(item, baseState, { isVisible: true, hasFocus: true }), true);
  // Active focused same channel suppresses toast
  assert.equal(
    shouldShowToastForEvent({ ...item, channel_id: "ch-2" }, baseState, { isVisible: true, hasFocus: true }),
    false,
  );
  // Unfocused tab on same channel still shows toast
  assert.equal(
    shouldShowToastForEvent({ ...item, channel_id: "ch-2" }, baseState, { isVisible: true, hasFocus: false }),
    true,
  );
  // Withdrawn item never toasts
  assert.equal(shouldShowToastForEvent({ ...item, withdrawn: true }, baseState), false);
  // DND suppresses toast
  const dndState = {
    ...baseState,
    entities: { ...baseState.entities, users: { currentUserId: "u1", statuses: { u1: "dnd" } } },
  };
  assert.equal(isUserDoNotDisturb(dndState), true);
  assert.equal(shouldShowToastForEvent(item, dndState), false);
  // DM-only mode suppresses in-app toast
  const dmOnly = {
    ...baseState,
    entities: {
      ...baseState.entities,
      preferences: {
        myPreferences: { [`${PREF_CATEGORY}--${PREF_NAMES.DELIVERY_MODE}`]: { value: "dm" } },
      },
    },
  };
  assert.equal(shouldShowToastForEvent(item, dmOnly), false);
});

test("getGraphemeInitials handles emoji, suffixes, CJK, and whitespace safely", () => {
  assert.equal(getGraphemeInitials("Sam Lee"), "SL");
  assert.equal(getGraphemeInitials("  dana  "), "D");
  assert.equal(getGraphemeInitials("Christopher Alexander Montgomery III"), "CM");
  assert.equal(getGraphemeInitials("王秀英"), "王");
  assert.equal(getGraphemeInitials("👩🏽‍💻 Priya"), "👩🏽‍💻P");
  assert.equal(getGraphemeInitials(""), "?");
});

test("resolveEmojiDisplay handles custom images, Unicode shortcodes, skin tones, and fallbacks", () => {
  const custom = resolveEmojiDisplay("shipit", "em-123", "/mm");
  assert.deepEqual(custom, {
    kind: "image",
    src: "/mm/api/v4/emoji/em-123/image",
    alt: ":shipit:",
    fallback: ":shipit:",
    label: ":shipit:",
  });

  const fire = resolveEmojiDisplay(":fire:", "", "");
  assert.equal(fire.kind, "unicode");
  assert.equal(fire.text, "\u{1F525}");

  const skin = resolveEmojiDisplay("+1::skin-tone-3", "", "");
  assert.equal(skin.kind, "unicode");
  assert.equal(skin.text, "\u{1F44D}");

  const unknown = resolveEmojiDisplay("totally_unknown_emoji", "", "");
  assert.deepEqual(unknown, {
    kind: "shortcode",
    text: ":totally_unknown_emoji:",
    label: ":totally_unknown_emoji:",
  });

  assert.equal(formatRelativeTime(1000, 5000), "just now");
  assert.equal(formatRelativeTime(1000, 121000), "2m ago");
});

test("requestJson retries GET on 500/network and never retries 4xx or POST", async () => {
  let getCalls = 0;
  const okAfterRetry = await requestJson(
    "/plugins/test/api/v1/inbox",
    { method: "GET" },
    {
      maxRetries: 2,
      delay: async () => {},
      fetch: async () => {
        getCalls++;
        if (getCalls === 1) {
          return { ok: false, status: 503, headers: new Headers() };
        }
        return { ok: true, status: 200, json: async () => ({ items: [], unread_count: 0 }) };
      },
    },
  );
  assert.equal(getCalls, 2);
  assert.equal(okAfterRetry.unread_count, 0);

  let calls403 = 0;
  await assert.rejects(
    () =>
      requestJson(
        "/plugins/test/api/v1/inbox",
        { method: "GET" },
        {
          maxRetries: 2,
          delay: async () => {},
          fetch: async () => {
            calls403++;
            return { ok: false, status: 403, headers: new Headers() };
          },
        },
      ),
    /permission/i,
  );
  assert.equal(calls403, 1);

  let postCalls = 0;
  await assert.rejects(
    () =>
      requestJson(
        "/plugins/test/api/v1/inbox/read",
        { method: "POST", body: "{}" },
        {
          maxRetries: 2,
          delay: async () => {},
          fetch: async () => {
            postCalls++;
            return { ok: false, status: 502, headers: new Headers() };
          },
        },
      ),
    /Retry/i,
  );
  assert.equal(postCalls, 1);
});

test("ReactionInboxStore preserves loaded items on background error and handles WS lifecycle", async () => {
  let shouldFail = false;
  const api = {
    getInbox: async () => {
      if (shouldFail) {
        throw new Error("Server unreachable");
      }
      return {
        items: [{ id: "1", post_id: "p1", reactor_id: "r1", emoji_name: "fire", channel_id: "c1", read: false }],
        unread_count: 1,
      };
    },
    markRead: async ({ all }) => ({
      items: [{ id: "1", post_id: "p1", reactor_id: "r1", emoji_name: "fire", channel_id: "c1", read: true }],
      unread_count: all ? 0 : 0,
    }),
    clearInbox: async () => ({ items: [], unread_count: 0 }),
  };

  const store = new ReactionInboxStore(api, () => ({
    entities: {
      users: { currentUserId: "u1", statuses: { u1: "online" } },
      channels: { currentChannelId: "c9" },
      preferences: { myPreferences: {} },
    },
  }));

  await store.loadInbox();
  assert.equal(store.getSnapshot().hasLoaded, true);
  assert.equal(store.getSnapshot().items.length, 1);
  assert.equal(store.getSnapshot().unreadCount, 1);

  // Background refresh error must preserve loaded list
  shouldFail = true;
  await store.loadInbox({ silent: true });
  assert.equal(store.getSnapshot().items.length, 1);
  assert.equal(store.getSnapshot().refreshError, "Server unreachable");
  assert.equal(store.getSnapshot().error, null);

  // Incoming WS reaction adds item & toast
  store.handleIncomingReaction({
    data: {
      item: {
        id: "2",
        post_id: "p2",
        reactor_id: "r2",
        emoji_name: "rocket",
        channel_id: "c2",
        read: false,
      },
      unread_count: 2,
      show_toast: true,
    },
  });
  assert.equal(store.getSnapshot().items.length, 2);
  assert.equal(store.getSnapshot().toasts.length, 1);

  // Withdrawn reaction clears unread and removes toast
  store.handleInboxUpdated({
    data: {
      reason: "reaction_removed",
      post_id: "p2",
      reactor_id: "r2",
      emoji_name: "rocket",
      unread_count: 1,
    },
  });
  assert.equal(store.getSnapshot().items[0].withdrawn, true);
  assert.equal(store.getSnapshot().items[0].read, true);
  assert.equal(store.getSnapshot().toasts.length, 0);

  // Mark all read and clear
  await store.markRead({ all: true });
  assert.equal(store.getSnapshot().unreadCount, 0);
  await store.clearAll();
  assert.equal(store.getSnapshot().items.length, 0);
  assert.equal(store.getSnapshot().cleared, true);
});

test("ReactionInboxStore.sendTest enqueues test toast, deduplicates WS echo, and keeps rows on 429", async () => {
  let fail429 = false;
  const testItem = {
    id: "test-1",
    post_id: "",
    channel_id: "reaction-notify-test",
    channel_type: "T",
    channel_display_name: "Test Preview",
    emoji_name: "tada",
    read: false,
    is_test: true,
  };
  const api = {
    getInbox: async () => ({ items: [], unread_count: 0 }),
    markRead: async () => ({ items: [], unread_count: 0 }),
    clearInbox: async () => ({ items: [], unread_count: 0 }),
    sendTest: async () => {
      if (fail429) {
        throw new Error("Rate limited. Try again in 5s.");
      }
      return {
        sent_in_app: true,
        sent_dm: false,
        message: "Test notification sent.",
        items: [testItem],
        unread_count: 1,
      };
    },
  };

  const store = new ReactionInboxStore(api, () => ({
    entities: {
      users: { currentUserId: "u1", statuses: { u1: "online" } },
      channels: { currentChannelId: "c1" },
      preferences: { myPreferences: {} },
    },
  }));

  await store.sendTest();
  assert.equal(store.getSnapshot().items.length, 1);
  assert.equal(store.getSnapshot().items[0].is_test, true);
  assert.equal(store.getSnapshot().toasts.length, 1);
  assert.equal(store.getSnapshot().notice, "Test notification sent.");

  // Matching WS echo must not duplicate item or toast
  store.handleIncomingReaction({
    data: { item: testItem, unread_count: 1, show_toast: true, is_test: true },
  });
  assert.equal(store.getSnapshot().items.length, 1);
  assert.equal(store.getSnapshot().toasts.length, 1);

  // Cooldown 429 preserves rows and sets inline error
  fail429 = true;
  await store.sendTest();
  assert.equal(store.getSnapshot().items.length, 1);
  assert.match(store.getSnapshot().refreshError, /5s/);
});

function blendOver(fgHex, fgAlpha, bgHex) {
  const [fr, fg, fb] = hexToRgb(fgHex);
  const [br, bg, bb] = hexToRgb(bgHex);
  const mix = (f, b) => Math.round(f * fgAlpha + b * (1 - fgAlpha));
  const toHex = (n) => n.toString(16).padStart(2, "0");
  return `#${toHex(mix(fr, br))}${toHex(mix(fg, bg))}${toHex(mix(fb, bb))}`;
}

test("isSafeInternalPermalink rejects protocol-relative and external redirects", () => {
  assert.equal(isSafeInternalPermalink("/core/pl/abc123"), true);
  assert.equal(isSafeInternalPermalink("/_redirect/pl/abc123"), true);
  assert.equal(isSafeInternalPermalink("//evil.example/phish"), false);
  assert.equal(isSafeInternalPermalink("/\\evil.example/phish"), false);
  assert.equal(isSafeInternalPermalink("https://evil.example"), false);
  assert.equal(isSafeInternalPermalink("javascript:alert(1)"), false);
  assert.equal(isSafeInternalPermalink(""), false);
});

test("detectDarkSurface distinguishes Mattermost Denim, Onyx, Indigo, and rgb backgrounds", () => {
  assert.equal(detectDarkSurface(null, "#ffffff"), false);
  assert.equal(detectDarkSurface(null, "#191b1f"), true); // Onyx
  assert.equal(detectDarkSurface(null, "#111827"), true); // Indigo
  assert.equal(detectDarkSurface(null, "rgb(25, 29, 36)"), true);
  assert.equal(detectDarkSurface(null, "rgb(255, 255, 255)"), false);
  const onyxState = {
    entities: { preferences: { myPreferences: { "theme--": { value: JSON.stringify({ centerChannelBg: "#191b1f" }) } } } },
  };
  assert.equal(detectDarkSurface(onyxState, ""), true);
});

test("Light, Denim, Onyx, Indigo, and alpha-blended palettes pass WCAG AA contrast", () => {
  // Default Light fallback
  assert.ok(contrastRatio("#1e2430", "#ffffff") >= 4.5, "Light fg/bg");
  assert.ok(contrastRatio("#0f766e", "#ffffff") >= 4.5, "Light accent text/bg");
  assert.ok(contrastRatio("#ffffff", "#0f766e") >= 4.5, "White on accent badge");
  assert.ok(contrastRatio("#b42318", "#ffffff") >= 4.5, "Light danger/bg");
  assert.ok(contrastRatio("#b42318", blendOver("#b42318", 0.08, "#ffffff")) >= 4.5, "Light danger banner");

  // Mattermost default Denim (#3f4350 text, muted 0.84 alpha on #ffffff and unread tint)
  const denimUnreadBg = blendOver("#0f766e", 0.1, "#ffffff");
  const denimMutedOnWhite = blendOver("#3f4350", 0.84, "#ffffff");
  const denimMutedOnUnread = blendOver("#3f4350", 0.84, denimUnreadBg);
  assert.ok(contrastRatio(denimMutedOnWhite, "#ffffff") >= 4.5, "Denim muted on white");
  assert.ok(contrastRatio(denimMutedOnUnread, denimUnreadBg) >= 4.5, "Denim muted on unread row");

  // Dark fallback, Onyx (#191b1f), and Indigo (#111827)
  for (const bg of ["#191d24", "#191b1f", "#111827"]) {
    assert.ok(contrastRatio("#edf2f7", bg) >= 4.5, `Dark fg on ${bg}`);
    assert.ok(contrastRatio("#b8c2d0", bg) >= 4.5, `Dark muted on ${bg}`);
    assert.ok(contrastRatio("#5eead4", bg) >= 4.5, `Dark accent on ${bg}`);
    assert.ok(contrastRatio("#fda29b", bg) >= 4.5, `Dark danger on ${bg}`);
    assert.ok(contrastRatio("#fda29b", blendOver("#f04438", 0.16, bg)) >= 4.5, `Dark danger banner on ${bg}`);
  }
});

test("repository contains zero literal em dashes and passes public privacy hash scan", () => {
  // SHA-256 hashes of forbidden internal identifiers so no private string lives in this public repo.
  const forbiddenTokenHashes = new Set([
    "04c1846245d0377f5161bd980045eb8bc8c9b04a2b494ad7a2576cc8f1215f7c",
    "b2855c92b0c2e2f8e688f793f4b50eb718d3545581b39509200462e39ad77328",
    "1712119272b0f1606024607855606ec38c5a18dbbc3c7d613641f3e9b5c49022",
    "6e7b31a8502135a8a782716e74595287948cb728be81ff472d5b28f07b16a4cc",
    "10483a73b1a8e43fbde69072d8d094fdbe2e61d3105ffdf328759e8d3d4a5d62",
    "de5a9cb2a655e505df7b2316b0811e02f3bd3146a9dc5890f0a4d0ef9c6f89f0",
  ]);

  const skipDirs = new Set([".git", "dist", "node_modules", "__pycache__"]);
  const textExts = new Set([".js", ".mjs", ".css", ".html", ".json", ".md", ".py", ".go", ".svg", ".mod"]);

  function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, out);
      } else if (textExts.has(path.extname(entry.name))) {
        out.push(full);
      }
    }
    return out;
  }

  for (const file of walk(ROOT)) {
    const content = fs.readFileSync(file, "utf-8");
    const rel = path.relative(ROOT, file);
    if (rel !== "tests/webapp.test.mjs") {
      assert.equal(content.includes("\u2014"), false, `Forbidden em dash found in ${rel}`);
    }
    const tokens = content.toLowerCase().match(/[a-z0-9._-]+/g) || [];
    for (const tok of tokens) {
      const h = crypto.createHash("sha256").update(tok).digest("hex");
      assert.equal(forbiddenTokenHashes.has(h), false, `Forbidden private identifier matched in ${rel}`);
    }
  }
});

test("readCsrfToken and requestJson attach X-CSRF-Token on mutating requests safely", async () => {
  assert.equal(readCsrfToken(null), "");
  assert.equal(readCsrfToken({ cookie: "X_MMCSRF=no; MMCSRF=rn_csrf_1" }), "rn_csrf_1");
  assert.equal(readCsrfToken({ cookie: "MMCSRF=a%2Bb%3Dc" }), "a+b=c");
  assert.equal(readCsrfToken({ cookie: "MMCSRF=%E0%A4%A" }), "%E0%A4%A");

  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers });
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const doc = { cookie: "MMCSRF=rn_csrf_1" };

  await requestJson("/plugins/x/api/v1/inbox", { method: "GET" }, { fetch: fakeFetch, document: doc });
  assert.equal(calls[0].headers["X-Requested-With"], "XMLHttpRequest");
  assert.equal(calls[0].headers["X-CSRF-Token"], undefined);

  await requestJson(
    "/plugins/x/api/v1/inbox/read",
    { method: "POST", body: "{}" },
    { fetch: fakeFetch, document: doc },
  );
  assert.equal(calls[1].headers["X-Requested-With"], "XMLHttpRequest");
  assert.equal(calls[1].headers["X-CSRF-Token"], "rn_csrf_1");

  await requestJson(
    "/plugins/x/api/v1/inbox/read",
    { method: "POST", body: "{}", headers: { "x-csrf-token": "override_tok" } },
    { fetch: fakeFetch, document: doc },
  );
  assert.equal(calls[2].headers["x-csrf-token"], "override_tok");
  assert.equal(calls[2].headers["X-CSRF-Token"], undefined);

  doc.cookie = "";
  await requestJson(
    "/plugins/x/api/v1/inbox/clear",
    { method: "POST", body: "{}" },
    { fetch: fakeFetch, document: doc },
  );
  assert.equal(calls[3].headers["X-CSRF-Token"], undefined);
});
