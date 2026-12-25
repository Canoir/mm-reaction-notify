import { navigateToPermalink } from "./api.js";
import { DELIVERY_MODES, MAX_INBOX_ITEMS } from "./config.js";
import { formatRelativeTime, resolveEmojiDisplay } from "./emoji.js";
import { getGraphemeInitials, resolvePreferences } from "./preferences.js";

function getReact() {
  return globalThis.React;
}

export function renderEmojiToken(h, item, basePath, useState) {
  const info = resolveEmojiDisplay(item.emoji_name, item.custom_emoji_id, basePath);
  const [imgFailed, setImgFailed] = useState(false);

  if (info.kind === "image" && !imgFailed) {
    return h("img", {
      className: "mmrn-emoji-img",
      src: info.src,
      alt: info.alt,
      title: info.label,
      width: 18,
      height: 18,
      onError: () => setImgFailed(true),
    });
  }
  if (info.kind === "unicode") {
    return h(
      "span",
      { className: "mmrn-emoji-inline", role: "img", "aria-label": info.label, title: info.label },
      info.text,
    );
  }
  return h("span", { className: "mmrn-emoji-shortcode", title: info.label }, info.fallback || info.text);
}

function AvatarCell({ item, basePath }) {
  const React = getReact();
  const h = React.createElement;
  const [failed, setFailed] = React.useState(false);

  if (!failed && item.reactor_id) {
    return h("img", {
      className: "mmrn-avatar",
      src: `${basePath}/api/v4/users/${encodeURIComponent(item.reactor_id)}/image`,
      alt: "",
      width: 32,
      height: 32,
      loading: "lazy",
      onError: () => setFailed(true),
    });
  }

  return h(
    "span",
    { className: "mmrn-avatar", "aria-hidden": "true" },
    getGraphemeInitials(item.reactor_display_name || item.reactor_username),
  );
}

function ReactionRow({ item, basePath, onJump, onMarkRead }) {
  const React = getReact();
  const h = React.createElement;
  const isUnread = !item.read && !item.withdrawn;
  const channelLabel =
    item.channel_type === "D"
      ? "Direct Message"
      : item.channel_type === "G"
        ? "Group Message"
        : item.channel_type === "T"
          ? item.channel_display_name || "Test Preview"
          : `#${item.channel_display_name || item.channel_name || "channel"}`;

  const rowClass = [
    "mmrn-row",
    isUnread ? "mmrn-row--unread" : "",
    item.withdrawn ? "mmrn-row--withdrawn" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return h(
    "li",
    { className: rowClass },
    h(
      "div",
      { className: "mmrn-row-wrap" },
      h(
        "button",
        {
          type: "button",
          className: "mmrn-row-btn",
          onClick: () => onJump(item),
          "aria-label": `${item.reactor_display_name || "Someone"} reacted with :${item.emoji_name}: in ${channelLabel}${isUnread ? " (Unread)" : ""}${item.withdrawn ? " (Removed)" : ""}`,
        },
        h(AvatarCell, { item, basePath }),
        h(
          "div",
          { className: "mmrn-row-content" },
          h(
            "div",
            { className: "mmrn-row-head" },
            h(
              "span",
              { className: "mmrn-row-summary" },
              h("span", { className: "mmrn-actor", dir: "auto" }, item.reactor_display_name || item.reactor_username || "Someone"),
              h("span", null, "reacted with"),
              renderEmojiToken(h, item, basePath, React.useState),
            ),
            h("span", { className: "mmrn-time" }, formatRelativeTime(item.created_at)),
          ),
          h(
            "div",
            { className: "mmrn-meta" },
            h("span", { dir: "auto" }, channelLabel),
            isUnread
              ? h(
                  "span",
                  { className: "mmrn-status-tag" },
                  h("span", { className: "mmrn-status-dot", "aria-hidden": "true" }),
                  "Unread",
                )
              : null,
            item.is_test
              ? h("span", { className: "mmrn-status-tag mmrn-status-tag--test" }, "Test")
              : null,
            item.withdrawn
              ? h("span", { className: "mmrn-status-tag mmrn-status-tag--removed" }, "Removed")
              : null,
          ),
          item.post_snippet
            ? h("p", { className: "mmrn-snippet", dir: "auto" }, item.post_snippet)
            : null,
        ),
      ),
      isUnread
        ? h(
            "button",
            {
              type: "button",
              className: "mmrn-row-mark-btn",
              title: "Mark as read",
              "aria-label": `Mark reaction from ${item.reactor_display_name || "user"} as read`,
              onClick: (e) => {
                e.stopPropagation();
                onMarkRead(item.id);
              },
            },
            "Read",
          )
        : null,
    ),
  );
}

export function createRhsPanel({ inboxStore, getReduxState, basePath }) {
  return function ReactionInboxPanel() {
    const React = getReact();
    const h = React.createElement;
    const [snap, setSnap] = React.useState(() => inboxStore.getSnapshot());
    const [confirmClear, setConfirmClear] = React.useState(false);

    React.useEffect(() => {
      const unsub = inboxStore.subscribe((next) => setSnap(next));
      if (!inboxStore.getSnapshot().hasLoaded && !inboxStore.getSnapshot().loading) {
        inboxStore.loadInbox();
      }
      return unsub;
    }, []);

    const prefs = resolvePreferences(getReduxState());
    const visibleItems =
      snap.filter === "unread"
        ? snap.items.filter((it) => !it.read && !it.withdrawn)
        : snap.items;

    const handleJump = (item) => {
      if (!item.read && !item.withdrawn) {
        inboxStore.markRead({ id: item.id });
      }
      if (item.is_test && !item.permalink) {
        inboxStore.setNotice("Test notification verified and marked as read.");
        return;
      }
      navigateToPermalink(item.permalink, basePath);
    };

    const handleClearClick = () => {
      if (!confirmClear) {
        setConfirmClear(true);
        return;
      }
      setConfirmClear(false);
      inboxStore.clearAll();
    };

    let bodyNode = null;
    if (snap.loading && !snap.hasLoaded) {
      bodyNode = h(
        "div",
        { role: "status", "aria-live": "polite", "aria-label": "Loading reaction notifications" },
        [0, 1, 2].map((idx) =>
          h(
            "div",
            { className: "mmrn-loading-row", key: idx },
            h("div", { className: "mmrn-skel-circle", "aria-hidden": "true" }),
            h(
              "div",
              { className: "mmrn-skel-lines", "aria-hidden": "true" },
              h("div", { className: "mmrn-skel-bar" }),
              h("div", { className: "mmrn-skel-bar mmrn-skel-bar--short" }),
            ),
          ),
        ),
        h("p", { className: "mmrn-terminus" }, "Loading reaction notifications..."),
      );
    } else if (snap.error && !snap.hasLoaded) {
      bodyNode = h(
        "div",
        { className: "mmrn-state", role: "alert" },
        h("h3", { className: "mmrn-state-title" }, "Could not load reactions"),
        h("p", { className: "mmrn-state-text" }, snap.error),
        h(
          "button",
          {
            type: "button",
            className: "mmrn-state-btn mmrn-state-btn--primary",
            onClick: () => inboxStore.loadInbox(),
          },
          "Retry",
        ),
      );
    } else if (snap.items.length === 0 && snap.cleared) {
      bodyNode = h(
        "div",
        { className: "mmrn-state" },
        h("h3", { className: "mmrn-state-title" }, "Inbox cleared"),
        h(
          "p",
          { className: "mmrn-state-text" },
          "New reactions added to your messages will appear here.",
        ),
        h(
          "button",
          {
            type: "button",
            className: "mmrn-state-btn mmrn-state-btn--primary",
            disabled: snap.testing,
            onClick: () => inboxStore.sendTest(),
          },
          snap.testing ? "Sending..." : "Send test notification",
        ),
      );
    } else if (snap.items.length === 0) {
      const isOff = prefs.deliveryMode === DELIVERY_MODES.OFF;
      bodyNode = h(
        "div",
        { className: "mmrn-state" },
        h(
          "h3",
          { className: "mmrn-state-title" },
          isOff ? "Reaction notifications are off" : "No reactions yet",
        ),
        h(
          "p",
          { className: "mmrn-state-text" },
          isOff
            ? "Open Settings > Reaction Notifications to turn on In-App Inbox or Bot DM alerts."
            : "When a teammate reacts to one of your messages, it appears here with a quick link to the post.",
        ),
        !isOff
          ? h(
              "button",
              {
                type: "button",
                className: "mmrn-state-btn mmrn-state-btn--primary",
                disabled: snap.testing,
                onClick: () => inboxStore.sendTest(),
              },
              snap.testing ? "Sending..." : "Send test notification",
            )
          : null,
      );
    } else if (visibleItems.length === 0 && snap.filter === "unread") {
      bodyNode = h(
        "div",
        { className: "mmrn-state" },
        h("h3", { className: "mmrn-state-title" }, "No unread reactions"),
        h(
          "p",
          { className: "mmrn-state-text" },
          "You have read every reaction notification currently in your inbox.",
        ),
        h(
          "button",
          {
            type: "button",
            className: "mmrn-state-btn",
            onClick: () => inboxStore.setFilter("all"),
          },
          "Show all reactions",
        ),
      );
    } else {
      bodyNode = h(
        React.Fragment,
        null,
        h(
          "ul",
          { className: "mmrn-list", "aria-label": "Reaction notifications" },
          visibleItems.map((item) =>
            h(ReactionRow, {
              key: item.id,
              item,
              basePath,
              onJump: handleJump,
              onMarkRead: (id) => inboxStore.markRead({ id }),
            }),
          ),
        ),
        h(
          "div",
          { className: "mmrn-terminus" },
          `Showing ${visibleItems.length} of ${snap.items.length} (max ${MAX_INBOX_ITEMS})`,
        ),
      );
    }

    return h(
      "section",
      { className: "mmrn-panel", "aria-label": "Reaction Notifications" },
      h(
        "div",
        { className: "mmrn-toolbar" },
        h(
          "div",
          { className: "mmrn-tabs", role: "group", "aria-label": "Filter reactions" },
          h(
            "button",
            {
              type: "button",
              "aria-pressed": snap.filter === "all",
              className: `mmrn-tab${snap.filter === "all" ? " mmrn-tab--active" : ""}`,
              onClick: () => {
                setConfirmClear(false);
                inboxStore.setFilter("all");
              },
            },
            "All",
          ),
          h(
            "button",
            {
              type: "button",
              "aria-pressed": snap.filter === "unread",
              className: `mmrn-tab${snap.filter === "unread" ? " mmrn-tab--active" : ""}`,
              onClick: () => {
                setConfirmClear(false);
                inboxStore.setFilter("unread");
              },
            },
            "Unread",
            snap.hasLoaded && snap.unreadCount > 0
              ? h("span", { className: "mmrn-tab-count" }, snap.unreadCount > 99 ? "99+" : String(snap.unreadCount))
              : null,
          ),
        ),
        h(
          "div",
          { className: "mmrn-actions" },
          h(
            "button",
            {
              type: "button",
              className: "mmrn-action-btn",
              disabled: snap.testing || snap.mutating,
              "aria-label": "Send test reaction notification",
              title: "Send a sample reaction notification to yourself",
              onClick: () => {
                setConfirmClear(false);
                inboxStore.sendTest();
              },
            },
            snap.testing ? "Sending..." : "Test",
          ),
          h(
            "button",
            {
              type: "button",
              className: "mmrn-action-btn",
              disabled: snap.unreadCount === 0 || snap.mutating,
              onClick: () => {
                setConfirmClear(false);
                inboxStore.markRead({ all: true });
              },
            },
            "Mark all read",
          ),
          h(
            "button",
            {
              type: "button",
              className: "mmrn-action-btn mmrn-action-btn--danger",
              disabled: snap.items.length === 0 || snap.mutating,
              onClick: handleClearClick,
              onBlur: () => setConfirmClear(false),
            },
            confirmClear ? "Confirm clear" : "Clear",
          ),
        ),
      ),
      snap.notice
        ? h(
            "div",
            { className: "mmrn-inline-notice", role: "status", "aria-live": "polite" },
            h("span", null, snap.notice),
            h(
              "button",
              {
                type: "button",
                className: "mmrn-notice-close",
                "aria-label": "Dismiss message",
                onClick: () => inboxStore.clearNotice(),
              },
              "OK",
            ),
          )
        : null,
      snap.refreshError
        ? h(
            "div",
            { className: "mmrn-inline-error", role: "alert" },
            h("span", null, snap.refreshError),
            h(
              "button",
              {
                type: "button",
                className: "mmrn-retry-btn",
                onClick: () => inboxStore.loadInbox({ silent: true }),
              },
              "Retry",
            ),
          )
        : null,
      h("div", { className: "mmrn-body" }, bodyNode),
    );
  };
}
