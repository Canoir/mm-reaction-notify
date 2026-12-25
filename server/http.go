package main

import (
	"encoding/json"
	"net/http"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
)

type markReadRequest struct {
	ID  string `json:"id"`
	All bool   `json:"all"`
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

// ServeHTTP exposes per-user authenticated endpoints strictly scoped to Mattermost-User-Id.
func (p *Plugin) ServeHTTP(c *plugin.Context, w http.ResponseWriter, r *http.Request) {
	if p.store == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "plugin not initialized"})
		return
	}

	userID := r.Header.Get("Mattermost-User-Id")
	if userID == "" {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}

	if r.Method == http.MethodPost && r.Header.Get("X-Requested-With") != "XMLHttpRequest" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "missing X-Requested-With header"})
		return
	}

	switch r.URL.Path {
	case "/api/v1/inbox":
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		p.handleGetInbox(w, userID)
	case "/api/v1/inbox/read":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		p.handleMarkRead(w, r, userID)
	case "/api/v1/inbox/clear":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		p.handleClearInbox(w, userID)
	case "/api/v1/inbox/test":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		p.handleTestInbox(w, userID)
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}
}

func (p *Plugin) handleGetInbox(w http.ResponseWriter, userID string) {
	state, err := p.store.GetInbox(userID)
	if err != nil {
		p.API.LogWarn("failed to load inbox", "user_id", userID, "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load inbox"})
		return
	}

	prefs := DefaultUserPrefs()
	if rawPrefs, appErr := p.API.GetPreferencesForUser(userID); appErr == nil {
		prefs = ResolveUserPrefs(rawPrefs)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"items":        state.Items,
		"unread_count": countUnread(state.Items),
		"prefs":        prefs,
	})
}

func (p *Plugin) handleMarkRead(w http.ResponseWriter, r *http.Request, userID string) {
	var body markReadRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request body"})
		return
	}
	if !body.All && body.ID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "id or all=true required"})
		return
	}

	updated, changed, err := p.store.MarkRead(userID, body.ID, body.All)
	if err != nil {
		p.API.LogWarn("failed to mark inbox read", "user_id", userID, "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to update inbox"})
		return
	}

	unread := countUnread(updated.Items)
	if changed {
		p.API.PublishWebSocketEvent(
			WSEventInboxUpdated,
			map[string]any{
				"unread_count": unread,
				"reason":       "mark_read",
				"id":           body.ID,
				"all":          body.All,
			},
			&model.WebsocketBroadcast{UserId: userID},
		)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"items":        updated.Items,
		"unread_count": unread,
	})
}

func (p *Plugin) handleClearInbox(w http.ResponseWriter, userID string) {
	updated, err := p.store.ClearInbox(userID)
	if err != nil {
		p.API.LogWarn("failed to clear inbox", "user_id", userID, "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to clear inbox"})
		return
	}

	p.API.PublishWebSocketEvent(
		WSEventInboxUpdated,
		map[string]any{
			"unread_count": 0,
			"reason":       "clear",
		},
		&model.WebsocketBroadcast{UserId: userID},
	)

	writeJSON(w, http.StatusOK, map[string]any{
		"items":        updated.Items,
		"unread_count": 0,
	})
}

func (p *Plugin) handleTestInbox(w http.ResponseWriter, userID string) {
	claimed, err := p.store.TryClaimTestCooldown(userID)
	if err != nil {
		p.API.LogWarn("failed to check test notification cooldown", "user_id", userID, "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to send test notification"})
		return
	}
	if !claimed {
		w.Header().Set("Retry-After", "5")
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error": "Please wait 5 seconds before sending another test notification.",
		})
		return
	}

	res, err := p.sendTestNotification(userID)
	if err != nil {
		p.API.LogWarn("failed to send test notification", "user_id", userID, "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to send test notification"})
		return
	}
	writeJSON(w, http.StatusOK, res)
}
