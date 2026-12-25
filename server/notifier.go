package main

import (
	"fmt"
	"hash/fnv"
	"strings"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
)

func (p *Plugin) burstMutexFor(recipientID, postID string) uint32 {
	h := fnv.New32a()
	_, _ = h.Write([]byte(recipientID))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(postID))
	return h.Sum32() % uint32(len(p.dmBurstLocks))
}

func (p *Plugin) nowMs() int64 {
	if p.clock != nil {
		return p.clock().UnixMilli()
	}
	return time.Now().UnixMilli()
}

func formatChannelLabel(channel *model.Channel) string {
	if channel == nil {
		return "a channel"
	}
	switch channel.Type {
	case model.ChannelTypeDirect:
		return "Direct Message"
	case model.ChannelTypeGroup:
		return "Group Message"
	default:
		label := strings.TrimSpace(channel.DisplayName)
		if label == "" {
			label = strings.TrimSpace(channel.Name)
		}
		if label == "" {
			return "a channel"
		}
		return "#" + label
	}
}

func formatSingleDM(emojiName, reactorName, channelLabel, snippet, permalink string) string {
	var b strings.Builder
	fmt.Fprintf(
		&b,
		":%s: **%s** reacted to your message in **%s**",
		emojiName,
		EscapeMarkdownInline(reactorName),
		EscapeMarkdownInline(channelLabel),
	)
	if safe := SanitizeBlockquote(snippet); safe != "" {
		fmt.Fprintf(&b, "\n> %s", safe)
	}
	fmt.Fprintf(&b, "\n[Jump to message](%s)", permalink)
	return b.String()
}

func formatCoalescedDM(rec *DMBurstRecord) string {
	if rec == nil || len(rec.Entries) == 0 {
		return ""
	}
	if len(rec.Entries) == 1 {
		e := rec.Entries[0]
		return formatSingleDM(e.EmojiName, e.ReactorDisplayName, rec.ChannelLabel, rec.Snippet, rec.Permalink)
	}

	emojiOrder := make([]string, 0, len(rec.Entries))
	grouped := make(map[string][]string, len(rec.Entries))
	seenPair := make(map[string]struct{}, len(rec.Entries))

	for _, e := range rec.Entries {
		pairKey := e.EmojiName + "\x00" + e.ReactorID
		if _, dup := seenPair[pairKey]; dup {
			continue
		}
		seenPair[pairKey] = struct{}{}
		if _, exists := grouped[e.EmojiName]; !exists {
			emojiOrder = append(emojiOrder, e.EmojiName)
		}
		grouped[e.EmojiName] = append(grouped[e.EmojiName], "**"+EscapeMarkdownInline(e.ReactorDisplayName)+"**")
	}

	var b strings.Builder
	fmt.Fprintf(&b, "New reactions on your message in **%s**:", EscapeMarkdownInline(rec.ChannelLabel))
	for _, emoji := range emojiOrder {
		names := grouped[emoji]
		if len(names) > 6 {
			display := strings.Join(names[:6], ", ")
			fmt.Fprintf(&b, "\n- :%s: %s, and %d more", emoji, display, len(names)-6)
		} else {
			fmt.Fprintf(&b, "\n- :%s: %s", emoji, strings.Join(names, ", "))
		}
	}
	if safe := SanitizeBlockquote(rec.Snippet); safe != "" {
		fmt.Fprintf(&b, "\n> %s", safe)
	}
	fmt.Fprintf(&b, "\n[Jump to message](%s)", rec.Permalink)
	return b.String()
}

func (p *Plugin) resolveTeamName(channel *model.Channel, recipientID string) string {
	if channel != nil && channel.TeamId != "" {
		if team, appErr := p.API.GetTeam(channel.TeamId); appErr == nil && team != nil && team.Name != "" {
			return team.Name
		}
	}
	if teams, appErr := p.API.GetTeamsForUser(recipientID); appErr == nil {
		for _, team := range teams {
			if team != nil && team.DeleteAt == 0 && team.Name != "" {
				return team.Name
			}
		}
	}
	return ""
}

func buildPermalink(teamName, postID string) string {
	if teamName != "" {
		return "/" + teamName + "/pl/" + postID
	}
	return "/_redirect/pl/" + postID
}

func (p *Plugin) handleReactionAdded(reaction *model.Reaction) {
	if reaction == nil || reaction.PostId == "" || reaction.UserId == "" || reaction.EmojiName == "" {
		return
	}
	if p.botUserID != "" && reaction.UserId == p.botUserID {
		return
	}

	post, appErr := p.API.GetPost(reaction.PostId)
	if appErr != nil || post == nil {
		return
	}
	if post.DeleteAt > 0 || post.Type != "" || post.UserId == "" {
		return
	}
	if post.UserId == reaction.UserId {
		return
	}

	author, appErr := p.API.GetUser(post.UserId)
	if appErr != nil || author == nil || author.IsBot || author.DeleteAt > 0 {
		return
	}

	// Privacy boundary: never deliver reaction details if the author is no longer a channel member.
	member, appErr := p.API.GetChannelMember(post.ChannelId, post.UserId)
	if appErr != nil || member == nil {
		return
	}

	rawPrefs, appErr := p.API.GetPreferencesForUser(post.UserId)
	if appErr != nil {
		p.API.LogWarn("failed to load preferences for reaction recipient", "user_id", post.UserId, "err", appErr.Error())
		return
	}
	prefs := ResolveUserPrefs(rawPrefs)
	if !prefs.IsEnabled() {
		return
	}

	if member.NotifyProps != nil && member.NotifyProps[model.MarkUnreadNotifyProp] == model.UserNotifyMention && !prefs.IncludeMuted {
		return
	}

	claimed, err := p.store.TryClaimDedupe(reaction.PostId, reaction.UserId, reaction.EmojiName)
	if err != nil {
		p.API.LogWarn("failed to claim reaction dedupe key", "err", err.Error())
		return
	}
	if !claimed {
		return
	}

	reactor, appErr := p.API.GetUser(reaction.UserId)
	if appErr != nil || reactor == nil {
		return
	}

	channel, appErr := p.API.GetChannel(post.ChannelId)
	if appErr != nil || channel == nil {
		return
	}

	teamName := p.resolveTeamName(channel, post.UserId)
	permalink := buildPermalink(teamName, post.Id)
	snippet := BuildPostSnippet(post, prefs.ShowSnippet)
	reactorName := FormatDisplayName(reactor)
	channelLabel := formatChannelLabel(channel)

	customEmojiID := ""
	if em, emErr := p.API.GetEmojiByName(reaction.EmojiName); emErr == nil && em != nil {
		customEmojiID = em.Id
	}

	now := p.nowMs()
	if reaction.CreateAt > 0 {
		now = reaction.CreateAt
	}

	if prefs.WantsInApp() {
		channelDisplayName := strings.TrimSpace(channel.DisplayName)
		if channelDisplayName == "" {
			channelDisplayName = channelLabel
		}
		item := InboxItem{
			ID:                 model.NewId(),
			PostID:             post.Id,
			ChannelID:          channel.Id,
			ChannelName:        channel.Name,
			ChannelDisplayName: channelDisplayName,
			ChannelType:        string(channel.Type),
			TeamName:           teamName,
			Permalink:          permalink,
			ReactorID:          reactor.Id,
			ReactorUsername:    reactor.Username,
			ReactorDisplayName: reactorName,
			EmojiName:          reaction.EmojiName,
			CustomEmojiID:      customEmojiID,
			PostSnippet:        snippet,
			CreatedAt:          now,
			Read:               false,
		}

		updated, err := p.store.PrependInboxItem(post.UserId, item)
		if err != nil {
			p.API.LogWarn("failed to persist reaction inbox item", "user_id", post.UserId, "err", err.Error())
		} else {
			p.API.PublishWebSocketEvent(
				WSEventReactionNotified,
				map[string]any{
					"item":         item.ToMap(),
					"unread_count": countUnread(updated.Items),
					"show_toast":   prefs.ShowToast,
				},
				&model.WebsocketBroadcast{UserId: post.UserId},
			)
		}
	}

	if prefs.WantsDM() && p.botUserID != "" {
		p.deliverBotDM(post.UserId, post.Id, reactor.Id, reactorName, reaction.EmojiName, channelLabel, snippet, permalink)
	}
}

func (p *Plugin) deliverBotDM(recipientID, postID, reactorID, reactorName, emojiName, channelLabel, snippet, permalink string) {
	lockIdx := p.burstMutexFor(recipientID, postID)
	p.dmBurstLocks[lockIdx].Lock()
	defer p.dmBurstLocks[lockIdx].Unlock()

	dmChannel, appErr := p.API.GetDirectChannel(p.botUserID, recipientID)
	if appErr != nil || dmChannel == nil {
		p.API.LogWarn("failed to open reaction notifier DM channel", "user_id", recipientID, "err", safeAppErr(appErr))
		return
	}

	now := p.nowMs()
	existingBurst, err := p.store.GetDMBurst(recipientID, postID)
	if err != nil {
		p.API.LogWarn("failed to read dm burst record", "err", err.Error())
		existingBurst = nil
	}

	entry := BurstEntry{
		ReactorID:          reactorID,
		ReactorDisplayName: reactorName,
		EmojiName:          emojiName,
		AddedAt:            now,
	}

	if existingBurst != nil && now-existingBurst.UpdatedAt <= DMBurstWindowMs && existingBurst.DMPostID != "" {
		existingPost, postErr := p.API.GetPost(existingBurst.DMPostID)
		if postErr == nil && existingPost != nil && existingPost.DeleteAt == 0 {
			existingBurst.Entries = append(existingBurst.Entries, entry)
			existingBurst.UpdatedAt = now
			existingPost.Message = formatCoalescedDM(existingBurst)
			if _, updErr := p.API.UpdatePost(existingPost); updErr == nil {
				if saveErr := p.store.SaveDMBurst(recipientID, postID, existingBurst); saveErr != nil {
					p.API.LogWarn("failed to update dm burst record", "err", saveErr.Error())
				}
				return
			}
		}
	}

	newBurst := &DMBurstRecord{
		DMChannelID:  dmChannel.Id,
		PostID:       postID,
		Permalink:    permalink,
		ChannelLabel: channelLabel,
		Snippet:      snippet,
		CreatedAt:    now,
		UpdatedAt:    now,
		Entries:      []BurstEntry{entry},
	}
	createdPost, appErr := p.API.CreatePost(&model.Post{
		UserId:    p.botUserID,
		ChannelId: dmChannel.Id,
		Message:   formatSingleDM(emojiName, reactorName, channelLabel, snippet, permalink),
	})
	if appErr != nil || createdPost == nil {
		p.API.LogWarn("failed to create reaction notifier DM post", "user_id", recipientID, "err", safeAppErr(appErr))
		return
	}
	newBurst.DMPostID = createdPost.Id
	if saveErr := p.store.SaveDMBurst(recipientID, postID, newBurst); saveErr != nil {
		p.API.LogWarn("failed to save dm burst record", "err", saveErr.Error())
	}
}

func (p *Plugin) handleReactionRemoved(reaction *model.Reaction) {
	if reaction == nil || reaction.PostId == "" || reaction.UserId == "" || reaction.EmojiName == "" {
		return
	}
	post, appErr := p.API.GetPost(reaction.PostId)
	if appErr != nil || post == nil || post.UserId == "" || post.UserId == reaction.UserId {
		return
	}
	updated, changed, err := p.store.MarkItemWithdrawn(post.UserId, reaction.PostId, reaction.UserId, reaction.EmojiName)
	if err != nil {
		p.API.LogWarn("failed to mark withdrawn reaction", "user_id", post.UserId, "err", err.Error())
		return
	}
	if !changed {
		return
	}
	p.API.PublishWebSocketEvent(
		WSEventInboxUpdated,
		map[string]any{
			"unread_count": countUnread(updated.Items),
			"reason":       "reaction_removed",
			"post_id":      reaction.PostId,
			"reactor_id":   reaction.UserId,
			"emoji_name":   reaction.EmojiName,
		},
		&model.WebsocketBroadcast{UserId: post.UserId},
	)
}

// TestNotificationResult reports the outcome of a user-initiated self-test notification.
type TestNotificationResult struct {
	SentInApp   bool        `json:"sent_in_app"`
	SentDM      bool        `json:"sent_dm"`
	Message     string      `json:"message"`
	Items       []InboxItem `json:"items"`
	UnreadCount int         `json:"unread_count"`
}

func (p *Plugin) sendTestNotification(userID string) (*TestNotificationResult, error) {
	prefs := DefaultUserPrefs()
	if rawPrefs, appErr := p.API.GetPreferencesForUser(userID); appErr == nil {
		prefs = ResolveUserPrefs(rawPrefs)
	}

	inbox, err := p.store.GetInbox(userID)
	if err != nil {
		return nil, err
	}

	result := &TestNotificationResult{
		Items:       inbox.Items,
		UnreadCount: countUnread(inbox.Items),
	}

	if !prefs.IsEnabled() {
		result.Message = "Reaction notifications are currently off. Enable In-App or Bot DM in Settings > Reaction Notifications to test."
		return result, nil
	}

	snippet := ""
	if prefs.ShowSnippet {
		snippet = "This is a sample reaction notification to verify your settings."
	}

	if prefs.WantsInApp() {
		item := InboxItem{
			ID:                 model.NewId(),
			PostID:             "",
			ChannelID:          "reaction-notify-test",
			ChannelName:        "test-preview",
			ChannelDisplayName: "Test Preview",
			ChannelType:        "T",
			Permalink:          "",
			ReactorID:          p.botUserID,
			ReactorUsername:    BotUsername,
			ReactorDisplayName: BotDisplayName,
			EmojiName:          "tada",
			PostSnippet:        snippet,
			CreatedAt:          p.nowMs(),
			Read:               false,
			IsTest:             true,
		}
		updated, prepErr := p.store.PrependInboxItem(userID, item)
		if prepErr != nil {
			return nil, prepErr
		}
		result.SentInApp = true
		result.Items = updated.Items
		result.UnreadCount = countUnread(updated.Items)

		p.API.PublishWebSocketEvent(
			WSEventReactionNotified,
			map[string]any{
				"item":         item.ToMap(),
				"unread_count": result.UnreadCount,
				"show_toast":   prefs.ShowToast,
				"is_test":      true,
			},
			&model.WebsocketBroadcast{UserId: userID},
		)
	}

	if prefs.WantsDM() && p.botUserID != "" {
		dmChannel, appErr := p.API.GetDirectChannel(p.botUserID, userID)
		if appErr != nil || dmChannel == nil {
			return nil, fmt.Errorf("open test dm channel: %s", safeAppErr(appErr))
		}
		var b strings.Builder
		b.WriteString(":tada: **Reaction Notifier** (Test) reacted to your sample message")
		if safe := SanitizeBlockquote(snippet); safe != "" {
			fmt.Fprintf(&b, "\n> %s", safe)
		}
		b.WriteString("\nAdjust delivery anytime in **Settings > Reaction Notifications**.")
		if _, postErr := p.API.CreatePost(&model.Post{
			UserId:    p.botUserID,
			ChannelId: dmChannel.Id,
			Message:   b.String(),
		}); postErr != nil {
			return nil, fmt.Errorf("create test dm post: %s", postErr.Error())
		}
		result.SentDM = true
	}

	switch {
	case result.SentInApp && result.SentDM:
		result.Message = "Test notification added to inbox and sent via Reaction Notifier DM."
	case result.SentInApp && !prefs.ShowToast:
		result.Message = "Test notification added to inbox (pop-up toasts are turned off in Settings)."
	case result.SentInApp:
		result.Message = "Test notification sent."
	case result.SentDM:
		result.Message = "Test Bot DM sent. Check your Reaction Notifier direct messages."
	default:
		result.Message = "Could not deliver test notification with current settings."
	}

	return result, nil
}

func safeAppErr(err *model.AppError) string {
	if err == nil {
		return "unknown error"
	}
	return err.Error()
}
