package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
)

const maxCASRetries = 16

var ErrCASConflict = errors.New("kv compare-and-set exceeded retry limit")

// InboxItem represents a single persisted reaction notification.
type InboxItem struct {
	ID                 string `json:"id"`
	PostID             string `json:"post_id"`
	ChannelID          string `json:"channel_id"`
	ChannelName        string `json:"channel_name"`
	ChannelDisplayName string `json:"channel_display_name"`
	ChannelType        string `json:"channel_type"`
	TeamName           string `json:"team_name"`
	Permalink          string `json:"permalink"`
	ReactorID          string `json:"reactor_id"`
	ReactorUsername    string `json:"reactor_username"`
	ReactorDisplayName string `json:"reactor_display_name"`
	EmojiName          string `json:"emoji_name"`
	CustomEmojiID      string `json:"custom_emoji_id,omitempty"`
	PostSnippet        string `json:"post_snippet"`
	CreatedAt          int64  `json:"created_at"`
	Read               bool   `json:"read"`
	Withdrawn          bool   `json:"withdrawn,omitempty"`
	IsTest             bool   `json:"is_test,omitempty"`
}

// InboxState holds a user's bounded newest-first list of reaction notifications.
type InboxState struct {
	Items []InboxItem `json:"items"`
}

// BurstEntry records one reaction inside a 2-minute Bot DM coalescing window.
type BurstEntry struct {
	ReactorID          string `json:"reactor_id"`
	ReactorDisplayName string `json:"reactor_display_name"`
	EmojiName          string `json:"emoji_name"`
	AddedAt            int64  `json:"added_at"`
}

// DMBurstRecord tracks an active coalesced Bot DM post for a recipient + target post.
type DMBurstRecord struct {
	DMPostID     string       `json:"dm_post_id"`
	DMChannelID  string       `json:"dm_channel_id"`
	PostID       string       `json:"post_id"`
	Permalink    string       `json:"permalink"`
	ChannelLabel string       `json:"channel_label"`
	Snippet      string       `json:"snippet"`
	CreatedAt    int64        `json:"created_at"`
	UpdatedAt    int64        `json:"updated_at"`
	Entries      []BurstEntry `json:"entries"`
}

// Store wraps Mattermost Plugin KV operations with atomic CAS and bounded key lengths.
type Store struct {
	api plugin.API
}

func NewStore(api plugin.API) *Store {
	return &Store{api: api}
}

func shortHash(parts ...string) string {
	h := sha256.New()
	for i, part := range parts {
		if i > 0 {
			h.Write([]byte{0})
		}
		h.Write([]byte(part))
	}
	return hex.EncodeToString(h.Sum(nil))[:24]
}

func inboxKey(userID string) string {
	return "inbox:" + userID
}

func dedupeKey(postID, reactorID, emojiName string) string {
	return "ded:" + shortHash(postID, reactorID, emojiName)
}

func dmBurstKey(recipientID, postID string) string {
	return "dmb:" + shortHash(recipientID, postID)
}

func testCooldownKey(userID string) string {
	return "tst:" + userID
}

func countUnread(items []InboxItem) int {
	n := 0
	for _, item := range items {
		if !item.Read && !item.Withdrawn {
			n++
		}
	}
	return n
}

// TryClaimDedupe atomically claims a 5-minute toggle-spam suppression key.
// Returns true when this reaction should proceed, false when it is a duplicate.
func (s *Store) TryClaimDedupe(postID, reactorID, emojiName string) (bool, error) {
	ok, appErr := s.api.KVSetWithOptions(
		dedupeKey(postID, reactorID, emojiName),
		[]byte("1"),
		model.PluginKVSetOptions{
			Atomic:          true,
			OldValue:        nil,
			ExpireInSeconds: DedupeTTLSeconds,
		},
	)
	if appErr != nil {
		return false, fmt.Errorf("dedupe kv set: %w", appErr)
	}
	return ok, nil
}

// TryClaimTestCooldown atomically enforces a short per-user cooldown on self-test notifications.
func (s *Store) TryClaimTestCooldown(userID string) (bool, error) {
	ok, appErr := s.api.KVSetWithOptions(
		testCooldownKey(userID),
		[]byte("1"),
		model.PluginKVSetOptions{
			Atomic:          true,
			OldValue:        nil,
			ExpireInSeconds: TestCooldownSeconds,
		},
	)
	if appErr != nil {
		return false, fmt.Errorf("test cooldown kv set: %w", appErr)
	}
	return ok, nil
}

// GetInbox reads a user's reaction inbox. Returns an empty InboxState if absent.
func (s *Store) GetInbox(userID string) (*InboxState, error) {
	raw, appErr := s.api.KVGet(inboxKey(userID))
	if appErr != nil {
		return nil, fmt.Errorf("inbox kv get: %w", appErr)
	}
	if len(raw) == 0 {
		return &InboxState{Items: []InboxItem{}}, nil
	}
	var state InboxState
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil, fmt.Errorf("inbox json decode: %w", err)
	}
	if state.Items == nil {
		state.Items = []InboxItem{}
	}
	return &state, nil
}

func (s *Store) updateInboxCAS(userID string, mutate func(state *InboxState) (bool, error)) (*InboxState, bool, error) {
	key := inboxKey(userID)
	for attempt := 0; attempt < maxCASRetries; attempt++ {
		oldBytes, appErr := s.api.KVGet(key)
		if appErr != nil {
			return nil, false, fmt.Errorf("inbox kv get: %w", appErr)
		}

		state := InboxState{Items: []InboxItem{}}
		if len(oldBytes) > 0 {
			if err := json.Unmarshal(oldBytes, &state); err != nil {
				// Recover cleanly from corrupt bytes rather than bricking the user's inbox forever.
				state = InboxState{Items: []InboxItem{}}
			}
			if state.Items == nil {
				state.Items = []InboxItem{}
			}
		}

		changed, err := mutate(&state)
		if err != nil {
			return nil, false, err
		}
		if !changed {
			return &state, false, nil
		}

		if len(state.Items) > MaxInboxItems {
			state.Items = state.Items[:MaxInboxItems]
		}

		newBytes, err := json.Marshal(state)
		if err != nil {
			return nil, false, fmt.Errorf("inbox json encode: %w", err)
		}

		var compareOld []byte
		if len(oldBytes) > 0 {
			compareOld = oldBytes
		}
		swapped, appErr := s.api.KVSetWithOptions(key, newBytes, model.PluginKVSetOptions{
			Atomic:          true,
			OldValue:        compareOld,
			ExpireInSeconds: InboxTTLSeconds,
		})
		if appErr != nil {
			return nil, false, fmt.Errorf("inbox kv cas: %w", appErr)
		}
		if swapped {
			return &state, true, nil
		}
	}
	return nil, false, ErrCASConflict
}

// PrependInboxItem atomically inserts an item at index 0 and enforces MaxInboxItems FIFO cap.
func (s *Store) PrependInboxItem(userID string, item InboxItem) (*InboxState, error) {
	state, _, err := s.updateInboxCAS(userID, func(st *InboxState) (bool, error) {
		updated := make([]InboxItem, 0, len(st.Items)+1)
		updated = append(updated, item)
		updated = append(updated, st.Items...)
		st.Items = updated
		return true, nil
	})
	return state, err
}

// MarkItemWithdrawn marks the latest non-withdrawn matching item as withdrawn (and read if still unread).
func (s *Store) MarkItemWithdrawn(userID, postID, reactorID, emojiName string) (*InboxState, bool, error) {
	return s.updateInboxCAS(userID, func(st *InboxState) (bool, error) {
		for i := range st.Items {
			it := &st.Items[i]
			if it.PostID == postID && it.ReactorID == reactorID && it.EmojiName == emojiName && !it.Withdrawn {
				it.Withdrawn = true
				it.Read = true
				return true, nil
			}
		}
		return false, nil
	})
}

// MarkRead marks one item (by ID) or all items as read.
func (s *Store) MarkRead(userID, itemID string, markAll bool) (*InboxState, bool, error) {
	return s.updateInboxCAS(userID, func(st *InboxState) (bool, error) {
		changed := false
		for i := range st.Items {
			if markAll || st.Items[i].ID == itemID {
				if !st.Items[i].Read {
					st.Items[i].Read = true
					changed = true
				}
				if !markAll {
					break
				}
			}
		}
		return changed, nil
	})
}

// ClearInbox empties a user's persisted reaction inbox.
func (s *Store) ClearInbox(userID string) (*InboxState, error) {
	state, _, err := s.updateInboxCAS(userID, func(st *InboxState) (bool, error) {
		if len(st.Items) == 0 {
			return false, nil
		}
		st.Items = []InboxItem{}
		return true, nil
	})
	return state, err
}

// GetDMBurst reads an active Bot DM burst record if present.
func (s *Store) GetDMBurst(recipientID, postID string) (*DMBurstRecord, error) {
	raw, appErr := s.api.KVGet(dmBurstKey(recipientID, postID))
	if appErr != nil {
		return nil, fmt.Errorf("dm burst kv get: %w", appErr)
	}
	if len(raw) == 0 {
		return nil, nil
	}
	var rec DMBurstRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return nil, fmt.Errorf("dm burst json decode: %w", err)
	}
	return &rec, nil
}

// SaveDMBurst persists a Bot DM burst record with TTL.
func (s *Store) SaveDMBurst(recipientID, postID string, rec *DMBurstRecord) error {
	raw, err := json.Marshal(rec)
	if err != nil {
		return fmt.Errorf("dm burst json encode: %w", err)
	}
	if _, appErr := s.api.KVSetWithOptions(dmBurstKey(recipientID, postID), raw, model.PluginKVSetOptions{
		ExpireInSeconds: DMBurstTTLSeconds,
	}); appErr != nil {
		return fmt.Errorf("dm burst kv set: %w", appErr)
	}
	return nil
}

// ToMap converts an InboxItem to map[string]any for WebSocket broadcast payloads.
func (item InboxItem) ToMap() map[string]any {
	return map[string]any{
		"id":                   item.ID,
		"post_id":              item.PostID,
		"channel_id":           item.ChannelID,
		"channel_name":         item.ChannelName,
		"channel_display_name": item.ChannelDisplayName,
		"channel_type":         item.ChannelType,
		"team_name":            item.TeamName,
		"permalink":            item.Permalink,
		"reactor_id":           item.ReactorID,
		"reactor_username":     item.ReactorUsername,
		"reactor_display_name": item.ReactorDisplayName,
		"emoji_name":           item.EmojiName,
		"custom_emoji_id":      item.CustomEmojiID,
		"post_snippet":         item.PostSnippet,
		"created_at":           item.CreatedAt,
		"read":                 item.Read,
		"withdrawn":            item.Withdrawn,
		"is_test":              item.IsTest,
	}
}
