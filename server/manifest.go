package main

const (
	// PluginID uniquely identifies this plugin in Mattermost.
	// Keep length <= 29 so "pp_" + PluginID stays within Mattermost's 32-char preference category column.
	PluginID = "com.vahedi.reaction-notify"

	// PrefCategory matches registry.registerUserSettings({ id: PluginID }).
	PrefCategory = "pp_" + PluginID

	// Bot identity created via EnsureBot on plugin activation.
	BotUsername    = "reaction-notify"
	BotDisplayName = "Reaction Notifier"
	BotDescription = "Delivers reaction notifications for your posts."

	// Unprefixed WebSocket event names. Mattermost automatically prefixes "custom_<PluginID>_".
	WSEventReactionNotified = "reaction_notified"
	WSEventInboxUpdated     = "inbox_updated"

	// MaxInboxItems bounds persisted per-user history inside Plugin KV.
	MaxInboxItems = 50

	// TTLs and coalescing windows.
	InboxTTLSeconds     = 30 * 24 * 3600 // 30 days
	DedupeTTLSeconds    = 5 * 60         // 5 minutes toggle-spam suppression
	DMBurstTTLSeconds   = 15 * 60        // 15 minutes burst state retention
	DMBurstWindowMs     = 2 * 60 * 1000  // 2 minutes coalescing window per post
	TestCooldownSeconds = 5              // 5 seconds per-user self-test rate limit
)
