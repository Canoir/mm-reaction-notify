package main

import (
	"fmt"
	"path/filepath"
	"sync"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
	"github.com/mattermost/mattermost/server/public/pluginapi"
)

// Plugin implements Mattermost server hooks and HTTP endpoints for Reaction Notifications.
type Plugin struct {
	plugin.MattermostPlugin

	botUserID    string
	store        *Store
	clock        func() time.Time
	dmBurstLocks [64]sync.Mutex
}

// OnActivate initializes the dedicated notification bot and KV store.
func (p *Plugin) OnActivate() error {
	p.store = NewStore(p.API)
	if p.clock == nil {
		p.clock = time.Now
	}

	client := pluginapi.NewClient(p.API, p.Driver)
	botOpts := []pluginapi.EnsureBotOption{
		// pluginapi.EnsureBot joins the plugin bundle path internally; pass a bundle-relative path.
		pluginapi.ProfileImagePath(filepath.Join("assets", "bot-avatar.png")),
	}

	botUserID, err := client.Bot.EnsureBot(&model.Bot{
		Username:    BotUsername,
		DisplayName: BotDisplayName,
		Description: BotDescription,
	}, botOpts...)
	if err != nil {
		return fmt.Errorf("failed to ensure reaction-notify bot: %w", err)
	}
	p.botUserID = botUserID
	return nil
}

// ReactionHasBeenAdded runs after Mattermost persists a reaction.
func (p *Plugin) ReactionHasBeenAdded(c *plugin.Context, reaction *model.Reaction) {
	if p.store == nil {
		return
	}
	p.handleReactionAdded(reaction)
}

// ReactionHasBeenRemoved runs after Mattermost deletes a reaction.
func (p *Plugin) ReactionHasBeenRemoved(c *plugin.Context, reaction *model.Reaction) {
	if p.store == nil {
		return
	}
	p.handleReactionRemoved(reaction)
}
