export function createHeaderIcon({ inboxStore }) {
  return function ReactionHeaderIcon() {
    const React = globalThis.React;
    const h = React.createElement;
    const [unread, setUnread] = React.useState(() => inboxStore.getSnapshot().unreadCount);

    React.useEffect(() => {
      return inboxStore.subscribe((next) => setUnread(next.unreadCount));
    }, []);

    return h(
      "span",
      { className: "mmrn-header-icon", "aria-hidden": "true" },
      h(
        "svg",
        {
          width: 18,
          height: 18,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 2,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", { d: "M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" }),
        h("path", { d: "M13.73 21a2 2 0 0 1-3.46 0" }),
      ),
      unread > 0
        ? h("span", { className: "mmrn-header-badge" }, unread > 99 ? "99+" : String(unread))
        : null,
    );
  };
}
