import { MAX_INBOX_ITEMS, MAX_VISIBLE_TOASTS } from "./config.js";
import { shouldShowToastForEvent } from "./preferences.js";

function computeUnread(items) {
  let n = 0;
  for (const item of items) {
    if (item && !item.read && !item.withdrawn) {
      n++;
    }
  }
  return n;
}

export function syncDocumentUnreadBadge(unreadCount) {
  if (typeof document === "undefined" || !document.documentElement) {
    return;
  }
  const n = Math.max(0, Number(unreadCount) || 0);
  if (n > 0) {
    document.documentElement.dataset.mmrnUnread = n > 99 ? "99+" : String(n);
  } else {
    delete document.documentElement.dataset.mmrnUnread;
  }
}

export class ReactionInboxStore {
  constructor(apiClient, getReduxState = () => null, options = {}) {
    this.api = apiClient;
    this.getReduxState = getReduxState;
    this.toastFn = options.shouldShowToast || shouldShowToastForEvent;
    this.listeners = new Set();
    this.activeRequest = null;

    this.state = {
      items: [],
      unreadCount: 0,
      hasLoaded: false,
      loading: false,
      refreshing: false,
      mutating: false,
      testing: false,
      error: null,
      refreshError: null,
      notice: null,
      cleared: false,
      filter: "all",
      toasts: [],
    };
  }

  setNotice(message) {
    this.emit({ notice: message ? String(message) : null });
  }

  clearNotice() {
    if (this.state.notice !== null) {
      this.emit({ notice: null });
    }
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot() {
    return this.state;
  }

  emit(patch) {
    this.state = { ...this.state, ...patch };
    syncDocumentUnreadBadge(this.state.unreadCount);
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch {
        // Keep other subscribers healthy if one consumer throws.
      }
    }
  }

  setFilter(filter) {
    const next = filter === "unread" ? "unread" : "all";
    if (next !== this.state.filter) {
      this.emit({ filter: next });
    }
  }

  async loadInbox({ silent = false } = {}) {
    if (this.activeRequest) {
      return this.activeRequest;
    }

    if (this.state.hasLoaded && silent) {
      this.emit({ refreshing: true, refreshError: null });
    } else if (this.state.hasLoaded) {
      this.emit({ refreshing: true, refreshError: null });
    } else {
      this.emit({ loading: true, error: null, refreshError: null });
    }

    const req = (async () => {
      try {
        const data = await this.api.getInbox();
        const items = Array.isArray(data?.items) ? data.items.slice(0, MAX_INBOX_ITEMS) : [];
        const unreadCount = typeof data?.unread_count === "number" ? data.unread_count : computeUnread(items);
        this.emit({
          items,
          unreadCount,
          hasLoaded: true,
          loading: false,
          refreshing: false,
          error: null,
          refreshError: null,
          cleared: items.length > 0 ? false : this.state.cleared,
        });
      } catch (err) {
        const msg = err?.message || "Could not load reaction notifications.";
        if (this.state.hasLoaded) {
          this.emit({
            loading: false,
            refreshing: false,
            refreshError: msg,
          });
        } else {
          this.emit({
            loading: false,
            refreshing: false,
            error: msg,
          });
        }
      } finally {
        this.activeRequest = null;
      }
    })();

    this.activeRequest = req;
    return req;
  }

  handleIncomingReaction(payload) {
    const data = payload?.data || payload;
    const item = data?.item;
    if (!item || !item.id) {
      return;
    }

    const existingIndex = this.state.items.findIndex((it) => it.id === item.id);
    const nextItems =
      existingIndex >= 0
        ? this.state.items.map((it, idx) => (idx === existingIndex ? item : it))
        : [item, ...this.state.items].slice(0, MAX_INBOX_ITEMS);

    const nextUnread =
      typeof data.unread_count === "number" ? data.unread_count : computeUnread(nextItems);

    let nextToasts = this.state.toasts;
    const reduxState = this.getReduxState();
    if (this.toastFn(item, reduxState, { serverShowToast: data.show_toast })) {
      const deduped = this.state.toasts.filter((t) => t.id !== item.id);
      nextToasts = [item, ...deduped].slice(0, MAX_VISIBLE_TOASTS);
    }

    this.emit({
      items: nextItems,
      unreadCount: nextUnread,
      hasLoaded: true,
      cleared: false,
      error: null,
      toasts: nextToasts,
    });
  }

  handleInboxUpdated(payload) {
    const data = payload?.data || payload;
    if (!data) {
      return;
    }

    if (data.reason === "clear") {
      this.emit({
        items: [],
        unreadCount: 0,
        cleared: true,
        toasts: [],
        refreshError: null,
      });
      return;
    }

    if (data.reason === "mark_read") {
      const nextItems = this.state.items.map((it) => {
        if (data.all || it.id === data.id) {
          return { ...it, read: true };
        }
        return it;
      });
      const nextUnread =
        typeof data.unread_count === "number" ? data.unread_count : computeUnread(nextItems);
      this.emit({ items: nextItems, unreadCount: nextUnread });
      return;
    }

    if (data.reason === "reaction_removed") {
      let matched = false;
      const nextItems = this.state.items.map((it) => {
        if (
          !matched &&
          !it.withdrawn &&
          it.post_id === data.post_id &&
          it.reactor_id === data.reactor_id &&
          it.emoji_name === data.emoji_name
        ) {
          matched = true;
          return { ...it, withdrawn: true, read: true };
        }
        return it;
      });
      const nextToasts = this.state.toasts.filter(
        (t) =>
          !(
            t.post_id === data.post_id &&
            t.reactor_id === data.reactor_id &&
            t.emoji_name === data.emoji_name
          ),
      );
      const nextUnread =
        typeof data.unread_count === "number" ? data.unread_count : computeUnread(nextItems);
      this.emit({
        items: nextItems,
        unreadCount: nextUnread,
        toasts: nextToasts,
      });
      return;
    }

    if (typeof data.unread_count === "number") {
      this.emit({ unreadCount: data.unread_count });
    }
  }

  dismissToast(id) {
    const nextToasts = this.state.toasts.filter((t) => t.id !== id);
    if (nextToasts.length !== this.state.toasts.length) {
      this.emit({ toasts: nextToasts });
    }
  }

  async markRead({ id = "", all = false } = {}) {
    if (!all && !id) {
      return;
    }
    const prevItems = this.state.items;
    const prevUnread = this.state.unreadCount;

    const optimisticItems = prevItems.map((it) =>
      all || it.id === id ? { ...it, read: true } : it,
    );
    this.emit({
      items: optimisticItems,
      unreadCount: computeUnread(optimisticItems),
      mutating: true,
      refreshError: null,
    });

    try {
      const data = await this.api.markRead({ id, all });
      const items = Array.isArray(data?.items) ? data.items.slice(0, MAX_INBOX_ITEMS) : optimisticItems;
      const unreadCount = typeof data?.unread_count === "number" ? data.unread_count : computeUnread(items);
      this.emit({ items, unreadCount, mutating: false, refreshError: null });
    } catch (err) {
      this.emit({
        items: prevItems,
        unreadCount: prevUnread,
        mutating: false,
        refreshError: err?.message || "Could not update read status. Try again.",
      });
    }
  }

  async clearAll() {
    if (this.state.items.length === 0) {
      return;
    }
    this.emit({ mutating: true, refreshError: null, notice: null });
    try {
      await this.api.clearInbox();
      this.emit({
        items: [],
        unreadCount: 0,
        cleared: true,
        mutating: false,
        toasts: [],
        refreshError: null,
      });
    } catch (err) {
      this.emit({
        mutating: false,
        refreshError: err?.message || "Could not clear reaction inbox. Try again.",
      });
    }
  }

  async sendTest() {
    if (this.state.testing) {
      return;
    }
    this.emit({ testing: true, refreshError: null, notice: null });
    try {
      const data = await this.api.sendTest();
      const items = Array.isArray(data?.items)
        ? data.items.slice(0, MAX_INBOX_ITEMS)
        : this.state.items;
      const unreadCount =
        typeof data?.unread_count === "number" ? data.unread_count : computeUnread(items);

      let nextToasts = this.state.toasts;
      const newest = items[0];
      if (data?.sent_in_app && newest?.is_test && newest.id) {
        const reduxState = this.getReduxState();
        if (this.toastFn(newest, reduxState, {})) {
          const deduped = this.state.toasts.filter((t) => t.id !== newest.id);
          nextToasts = [newest, ...deduped].slice(0, MAX_VISIBLE_TOASTS);
        }
      }

      this.emit({
        items,
        unreadCount,
        hasLoaded: true,
        cleared: items.length > 0 ? false : this.state.cleared,
        testing: false,
        toasts: nextToasts,
        refreshError: null,
        notice: data?.message || "Test notification sent.",
      });
    } catch (err) {
      this.emit({
        testing: false,
        refreshError: err?.message || "Could not send test notification. Try again.",
      });
    }
  }

  forcePreviewState(patch) {
    this.emit(patch);
  }
}
