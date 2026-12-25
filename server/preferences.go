package main

import "github.com/mattermost/mattermost/server/public/model"

const (
	PrefDeliveryMode  = "delivery_mode"
	PrefShowToast     = "show_toast"
	PrefMutedChannels = "muted_channels"
	PrefShowSnippet   = "show_snippet"

	DeliveryOff   = "off"
	DeliveryInApp = "in_app"
	DeliveryDM    = "dm"
	DeliveryBoth  = "both"

	ToastOn  = "on"
	ToastOff = "off"

	MutedSkip   = "skip"
	MutedNotify = "notify"

	SnippetShow = "show"
	SnippetHide = "hide"
)

// UserPrefs represents a user's validated settings for Reaction Notifications.
type UserPrefs struct {
	DeliveryMode string `json:"delivery_mode"`
	ShowToast    bool   `json:"show_toast"`
	IncludeMuted bool   `json:"include_muted"`
	ShowSnippet  bool   `json:"show_snippet"`
}

// DefaultUserPrefs returns the workspace defaults: in-app inbox & toast ON, Bot DM OFF.
func DefaultUserPrefs() UserPrefs {
	return UserPrefs{
		DeliveryMode: DeliveryInApp,
		ShowToast:    true,
		IncludeMuted: false,
		ShowSnippet:  true,
	}
}

// ResolveUserPrefs parses Mattermost user preferences for PrefCategory with safe defaults.
func ResolveUserPrefs(prefs []model.Preference) UserPrefs {
	resolved := DefaultUserPrefs()
	for _, pref := range prefs {
		if pref.Category != PrefCategory {
			continue
		}
		switch pref.Name {
		case PrefDeliveryMode:
			switch pref.Value {
			case DeliveryOff, DeliveryInApp, DeliveryDM, DeliveryBoth:
				resolved.DeliveryMode = pref.Value
			}
		case PrefShowToast:
			switch pref.Value {
			case ToastOn:
				resolved.ShowToast = true
			case ToastOff:
				resolved.ShowToast = false
			}
		case PrefMutedChannels:
			switch pref.Value {
			case MutedSkip:
				resolved.IncludeMuted = false
			case MutedNotify:
				resolved.IncludeMuted = true
			}
		case PrefShowSnippet:
			switch pref.Value {
			case SnippetShow:
				resolved.ShowSnippet = true
			case SnippetHide:
				resolved.ShowSnippet = false
			}
		}
	}
	return resolved
}

// IsEnabled returns true if at least one delivery mode is active.
func (u UserPrefs) IsEnabled() bool {
	return u.DeliveryMode != DeliveryOff
}

// WantsInApp returns true when reactions should populate the RHS inbox and emit WebSocket events.
func (u UserPrefs) WantsInApp() bool {
	return u.DeliveryMode == DeliveryInApp || u.DeliveryMode == DeliveryBoth
}

// WantsDM returns true when reactions should be delivered via Bot DM.
func (u UserPrefs) WantsDM() bool {
	return u.DeliveryMode == DeliveryDM || u.DeliveryMode == DeliveryBoth
}
