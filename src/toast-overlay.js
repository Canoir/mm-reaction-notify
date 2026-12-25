import { navigateToPermalink } from "./api.js";
import { TOAST_AUTO_DISMISS_MS } from "./config.js";
import { renderEmojiToken } from "./rhs-panel.js";

function ToastCard({ item, basePath, onDismiss, onJump }) {
  const React = globalThis.React;
  const h = React.createElement;
  const [paused, setPaused] = React.useState(false);

  React.useEffect(() => {
    if (paused) {
      return undefined;
    }
    const timer = setTimeout(() => onDismiss(item.id), TOAST_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [item.id, paused, onDismiss]);

  const channelLabel =
    item.channel_type === "D"
      ? "Direct Message"
      : item.channel_type === "G"
        ? "Group Message"
        : item.channel_type === "T"
          ? item.channel_display_name || "Test Preview"
          : `#${item.channel_display_name || item.channel_name || "channel"}`;

  return h(
    "div",
    {
      className: "mmrn-toast",
      role: "status",
      "aria-live": "polite",
      onMouseEnter: () => setPaused(true),
      onMouseLeave: () => setPaused(false),
      onFocus: () => setPaused(true),
      onBlur: (e) => {
        if (!e.currentTarget || !e.currentTarget.contains(e.relatedTarget)) {
          setPaused(false);
        }
      },
      onKeyDown: (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onDismiss(item.id);
        }
      },
    },
    h(
      "button",
      {
        type: "button",
        className: "mmrn-toast-main",
        onClick: () => onJump(item),
        "aria-label": `Open reaction from ${item.reactor_display_name || "Someone"} in ${channelLabel}`,
      },
      renderEmojiToken(h, item, basePath, React.useState),
      h(
        "div",
        { style: { minWidth: 0, flex: "1 1 auto" } },
        h(
          "div",
          { className: "mmrn-toast-title", dir: "auto" },
          h("strong", null, item.reactor_display_name || item.reactor_username || "Someone"),
          ` reacted in ${channelLabel}`,
        ),
        item.post_snippet
          ? h("div", { className: "mmrn-toast-sub", dir: "auto" }, item.post_snippet)
          : null,
      ),
    ),
    h(
      "button",
      {
        type: "button",
        className: "mmrn-toast-close",
        "aria-label": "Dismiss notification",
        onClick: () => onDismiss(item.id),
      },
      h(
        "svg",
        {
          width: 14,
          height: 14,
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 2,
          strokeLinecap: "round",
          "aria-hidden": "true",
        },
        h("path", { d: "M4 4l8 8M12 4l-8 8" }),
      ),
    ),
  );
}

export function createToastOverlay({ inboxStore, basePath }) {
  return function ReactionToastOverlay() {
    const React = globalThis.React;
    const h = React.createElement;
    const [toasts, setToasts] = React.useState(() => inboxStore.getSnapshot().toasts);

    React.useEffect(() => {
      return inboxStore.subscribe((next) => setToasts(next.toasts));
    }, []);

    if (!toasts || toasts.length === 0) {
      return null;
    }

    const handleJump = (item) => {
      inboxStore.dismissToast(item.id);
      if (!item.read && !item.withdrawn) {
        inboxStore.markRead({ id: item.id });
      }
      if (item.is_test && !item.permalink) {
        inboxStore.setNotice("Test notification verified and marked as read.");
        return;
      }
      navigateToPermalink(item.permalink, basePath);
    };

    return h(
      "div",
      { className: "mmrn-toast-stack", "aria-label": "New reaction alerts" },
      toasts.map((item) =>
        h(ToastCard, {
          key: item.id,
          item,
          basePath,
          onDismiss: (id) => inboxStore.dismissToast(id),
          onJump: handleJump,
        }),
      ),
    );
  };
}
