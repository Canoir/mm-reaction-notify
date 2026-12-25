package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin/plugintest"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

// memoryKV implements thread-safe atomic KVGet / KVSetWithOptions / KVDelete for unit tests.
type memoryKV struct {
	mu           sync.Mutex
	data         map[string][]byte
	injectOnce   bool
	injectedCAS  bool
}

func newMemoryKV() *memoryKV {
	return &memoryKV{data: make(map[string][]byte)}
}

func (m *memoryKV) attach(api *plugintest.API) {
	api.On("KVGet", mock.AnythingOfType("string")).Return(
		func(key string) []byte {
			m.mu.Lock()
			defer m.mu.Unlock()
			val, ok := m.data[key]
			if !ok {
				return nil
			}
			cp := make([]byte, len(val))
			copy(cp, val)
			return cp
		},
		func(key string) *model.AppError { return nil },
	)

	api.On("KVSetWithOptions", mock.AnythingOfType("string"), mock.Anything, mock.AnythingOfType("model.PluginKVSetOptions")).Return(
		func(key string, value []byte, opts model.PluginKVSetOptions) bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			if m.injectOnce && !m.injectedCAS && opts.Atomic && len(key) >= 6 && key[:6] == "inbox:" {
				m.injectedCAS = true
				return false
			}
			cur, exists := m.data[key]
			if opts.Atomic {
				if opts.OldValue == nil {
					if exists {
						return false
					}
				} else {
					if !exists || !bytes.Equal(cur, opts.OldValue) {
						return false
					}
				}
			}
			cp := make([]byte, len(value))
			copy(cp, value)
			m.data[key] = cp
			return true
		},
		func(key string, value []byte, opts model.PluginKVSetOptions) *model.AppError { return nil },
	)

	api.On("LogWarn", mock.Anything, mock.Anything, mock.Anything, mock.Anything, mock.Anything).Maybe()
	api.On("LogWarn", mock.Anything, mock.Anything, mock.Anything).Maybe()
}

func newTestPlugin(t *testing.T, start time.Time) (*Plugin, *plugintest.API, *memoryKV, *time.Time) {
	t.Helper()
	api := &plugintest.API{}
	kv := newMemoryKV()
	kv.attach(api)
	now := start
	p := &Plugin{
		botUserID: "bot-id",
		store:     NewStore(api),
		clock:     func() time.Time { return now },
	}
	p.SetAPI(api)
	return p, api, kv, &now
}

func makePref(name, val string) model.Preference {
	return model.Preference{Category: PrefCategory, Name: name, Value: val}
}

func TestPrefCategoryFitsMattermostLimit(t *testing.T) {
	assert.LessOrEqual(t, len(PrefCategory), 32, "pp_<PluginID> must be <= 32 chars")
	assert.Equal(t, "pp_com.vahedi.reaction-notify", PrefCategory)
}

func TestResolveUserPrefsDefaultsAndValidation(t *testing.T) {
	d := ResolveUserPrefs(nil)
	assert.Equal(t, DeliveryInApp, d.DeliveryMode)
	assert.True(t, d.ShowToast)
	assert.False(t, d.IncludeMuted)
	assert.True(t, d.ShowSnippet)

	custom := ResolveUserPrefs([]model.Preference{
		makePref(PrefDeliveryMode, DeliveryBoth),
		makePref(PrefShowToast, ToastOff),
		makePref(PrefMutedChannels, MutedNotify),
		makePref(PrefShowSnippet, SnippetHide),
	})
	assert.Equal(t, DeliveryBoth, custom.DeliveryMode)
	assert.False(t, custom.ShowToast)
	assert.True(t, custom.IncludeMuted)
	assert.False(t, custom.ShowSnippet)

	corrupt := ResolveUserPrefs([]model.Preference{
		makePref(PrefDeliveryMode, "invalid"),
		makePref(PrefShowToast, "maybe"),
		makePref(PrefMutedChannels, "nope"),
		makePref(PrefShowSnippet, "unknown"),
	})
	assert.Equal(t, DefaultUserPrefs(), corrupt)
}

func TestIgnoredReactionsSelfBotSystemDeletedNonMember(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)

	t.Run("self reaction", func(t *testing.T) {
		p, api, _, _ := newTestPlugin(t, t0)
		api.On("GetPost", "post-1").Return(&model.Post{Id: "post-1", UserId: "author-1", ChannelId: "ch-1"}, nil)
		p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "post-1", UserId: "author-1", EmojiName: "+1"})
		api.AssertNotCalled(t, "PublishWebSocketEvent", mock.Anything, mock.Anything, mock.Anything)
		api.AssertNotCalled(t, "CreatePost", mock.Anything)
	})

	t.Run("notification bot reactor", func(t *testing.T) {
		p, api, _, _ := newTestPlugin(t, t0)
		p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "post-1", UserId: "bot-id", EmojiName: "+1"})
		api.AssertNotCalled(t, "GetPost", mock.Anything)
	})

	t.Run("bot authored post", func(t *testing.T) {
		p, api, _, _ := newTestPlugin(t, t0)
		api.On("GetPost", "post-1").Return(&model.Post{Id: "post-1", UserId: "bot-author", ChannelId: "ch-1"}, nil)
		api.On("GetUser", "bot-author").Return(&model.User{Id: "bot-author", IsBot: true}, nil)
		p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "post-1", UserId: "reactor-1", EmojiName: "+1"})
		api.AssertNotCalled(t, "PublishWebSocketEvent", mock.Anything, mock.Anything, mock.Anything)
	})

	t.Run("system post and deleted post", func(t *testing.T) {
		p, api, _, _ := newTestPlugin(t, t0)
		api.On("GetPost", "sys-post").Return(&model.Post{Id: "sys-post", UserId: "author-1", Type: model.PostTypeAddToChannel}, nil)
		api.On("GetPost", "del-post").Return(&model.Post{Id: "del-post", UserId: "author-1", DeleteAt: 12345}, nil)
		p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "sys-post", UserId: "reactor-1", EmojiName: "fire"})
		p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "del-post", UserId: "reactor-1", EmojiName: "fire"})
		api.AssertNotCalled(t, "GetUser", mock.Anything)
	})

	t.Run("author removed from private channel", func(t *testing.T) {
		p, api, _, _ := newTestPlugin(t, t0)
		api.On("GetPost", "post-priv").Return(&model.Post{Id: "post-priv", UserId: "author-1", ChannelId: "priv-ch"}, nil)
		api.On("GetUser", "author-1").Return(&model.User{Id: "author-1", Username: "alice"}, nil)
		api.On("GetChannelMember", "priv-ch", "author-1").Return(nil, model.NewAppError("GetChannelMember", "missing", nil, "", http.StatusNotFound))
		p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "post-priv", UserId: "reactor-1", EmojiName: "eyes"})
		api.AssertNotCalled(t, "PublishWebSocketEvent", mock.Anything, mock.Anything, mock.Anything)
		api.AssertNotCalled(t, "CreatePost", mock.Anything)
	})
}

func TestMutedChannelPreference(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)

	setup := func(includeMuted string) (*Plugin, *plugintest.API) {
		p, api, _, _ := newTestPlugin(t, t0)
		api.On("GetPost", "p1").Return(&model.Post{Id: "p1", UserId: "a1", ChannelId: "c1", Message: "hello"}, nil)
		api.On("GetUser", "a1").Return(&model.User{Id: "a1", Username: "alice"}, nil)
		api.On("GetChannelMember", "c1", "a1").Return(&model.ChannelMember{
			ChannelId:   "c1",
			UserId:      "a1",
			NotifyProps: model.StringMap{model.MarkUnreadNotifyProp: model.UserNotifyMention},
		}, nil)
		prefs := []model.Preference{}
		if includeMuted != "" {
			prefs = append(prefs, makePref(PrefMutedChannels, includeMuted))
		}
		api.On("GetPreferencesForUser", "a1").Return(prefs, nil)
		return p, api
	}

	pSkip, apiSkip := setup(MutedSkip)
	pSkip.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "p1", UserId: "r1", EmojiName: "fire"})
	apiSkip.AssertNotCalled(t, "PublishWebSocketEvent", mock.Anything, mock.Anything, mock.Anything)

	pNotify, apiNotify := setup(MutedNotify)
	apiNotify.On("GetUser", "r1").Return(&model.User{Id: "r1", Username: "bob", FirstName: "Bob", LastName: "Lee"}, nil)
	apiNotify.On("GetChannel", "c1").Return(&model.Channel{Id: "c1", Name: "random", DisplayName: "Random", Type: model.ChannelTypeOpen, TeamId: "t1"}, nil)
	apiNotify.On("GetTeam", "t1").Return(&model.Team{Id: "t1", Name: "eng"}, nil)
	apiNotify.On("GetEmojiByName", "fire").Return(nil, model.NewAppError("GetEmojiByName", "not_found", nil, "", http.StatusNotFound))
	apiNotify.On("PublishWebSocketEvent", WSEventReactionNotified, mock.Anything, mock.Anything).Return()
	pNotify.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "p1", UserId: "r1", EmojiName: "fire"})
	apiNotify.AssertCalled(t, "PublishWebSocketEvent", WSEventReactionNotified, mock.Anything, &model.WebsocketBroadcast{UserId: "a1"})
}

func TestDefaultInAppDeliveryCustomEmojiAndDedupe(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	p, api, kv, _ := newTestPlugin(t, t0)
	kv.injectOnce = true // prove CAS retry succeeds cleanly

	api.On("GetPost", "p1").Return(&model.Post{Id: "p1", UserId: "a1", ChannelId: "c1", Message: "سلام تیم! Deploy done."}, nil)
	api.On("GetUser", "a1").Return(&model.User{Id: "a1", Username: "alice"}, nil)
	api.On("GetUser", "r1").Return(&model.User{Id: "r1", Username: "bob", FirstName: "Bob"}, nil)
	api.On("GetChannelMember", "c1", "a1").Return(&model.ChannelMember{ChannelId: "c1", UserId: "a1"}, nil)
	api.On("GetPreferencesForUser", "a1").Return([]model.Preference{}, nil)
	api.On("GetChannel", "c1").Return(&model.Channel{Id: "c1", Name: "releases", DisplayName: "Releases", Type: model.ChannelTypeOpen, TeamId: "t1"}, nil)
	api.On("GetTeam", "t1").Return(&model.Team{Id: "t1", Name: "core"}, nil)
	api.On("GetEmojiByName", "shipit").Return(&model.Emoji{Id: "em-123", Name: "shipit"}, nil)

	var wsPayload map[string]any
	api.On("PublishWebSocketEvent", WSEventReactionNotified, mock.Anything, &model.WebsocketBroadcast{UserId: "a1"}).Run(func(args mock.Arguments) {
		wsPayload = args.Get(1).(map[string]any)
	}).Return()

	p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "p1", UserId: "r1", EmojiName: "shipit"})
	// Same user + post + emoji within 5m must be suppressed by dedupe.
	p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "p1", UserId: "r1", EmojiName: "shipit"})

	require.NotNil(t, wsPayload)
	assert.Equal(t, 1, wsPayload["unread_count"])
	assert.Equal(t, true, wsPayload["show_toast"])
	item := wsPayload["item"].(map[string]any)
	assert.Equal(t, "em-123", item["custom_emoji_id"])
	assert.Equal(t, "/core/pl/p1", item["permalink"])
	assert.Equal(t, "سلام تیم! Deploy done.", item["post_snippet"])

	// Default mode is in_app, so no Bot DM should be created.
	api.AssertNotCalled(t, "CreatePost", mock.Anything)
	api.AssertNumberOfCalls(t, "PublishWebSocketEvent", 1)

	inbox, err := p.store.GetInbox("a1")
	require.NoError(t, err)
	assert.Len(t, inbox.Items, 1)
	assert.True(t, kv.injectedCAS, "CAS retry path should have been exercised")
}

func TestBotDMBurstCoalescingAndPrivacyMode(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	p, api, _, nowPtr := newTestPlugin(t, t0)

	api.On("GetPost", "target-p").Return(&model.Post{Id: "target-p", UserId: "a1", ChannelId: "c1", Message: "secret project note"}, nil)
	api.On("GetUser", "a1").Return(&model.User{Id: "a1", Username: "alice"}, nil)
	api.On("GetUser", "r1").Return(&model.User{Id: "r1", Username: "bob", FirstName: "Bob"}, nil)
	api.On("GetUser", "r2").Return(&model.User{Id: "r2", Username: "carol", FirstName: "Carol"}, nil)
	api.On("GetUser", "r3").Return(&model.User{Id: "r3", Username: "dan", FirstName: "Dan"}, nil)
	api.On("GetChannelMember", "c1", "a1").Return(&model.ChannelMember{ChannelId: "c1", UserId: "a1"}, nil)
	api.On("GetPreferencesForUser", "a1").Return([]model.Preference{
		makePref(PrefDeliveryMode, DeliveryDM),
		makePref(PrefShowSnippet, SnippetHide),
	}, nil)
	api.On("GetChannel", "c1").Return(&model.Channel{Id: "c1", Name: "ops", DisplayName: "Ops", Type: model.ChannelTypeOpen, TeamId: "t1"}, nil)
	api.On("GetTeam", "t1").Return(&model.Team{Id: "t1", Name: "core"}, nil)
	api.On("GetEmojiByName", mock.Anything).Return(nil, model.NewAppError("GetEmojiByName", "missing", nil, "", http.StatusNotFound))
	api.On("GetDirectChannel", "bot-id", "a1").Return(&model.Channel{Id: "dm-bot-a1", Type: model.ChannelTypeDirect}, nil)

	var dmPosts []*model.Post
	api.On("CreatePost", mock.AnythingOfType("*model.Post")).Return(
		func(post *model.Post) *model.Post {
			cp := post.Clone()
			cp.Id = fmt.Sprintf("dm-%d", len(dmPosts)+1)
			dmPosts = append(dmPosts, cp)
			return cp
		},
		func(post *model.Post) *model.AppError { return nil },
	)
	api.On("GetPost", "dm-1").Return(func(id string) *model.Post {
		return dmPosts[0].Clone()
	}, func(id string) *model.AppError { return nil })
	var updatedMsg string
	api.On("UpdatePost", mock.AnythingOfType("*model.Post")).Return(
		func(post *model.Post) *model.Post {
			updatedMsg = post.Message
			dmPosts[0].Message = post.Message
			return post
		},
		func(post *model.Post) *model.AppError { return nil },
	)

	// 1st reaction creates dm-1 without snippet (privacy mode).
	p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "target-p", UserId: "r1", EmojiName: "thumbsup"})
	require.Len(t, dmPosts, 1)
	assert.Contains(t, dmPosts[0].Message, ":thumbsup: **Bob**")
	assert.NotContains(t, dmPosts[0].Message, "secret project note")
	assert.Contains(t, dmPosts[0].Message, "[Jump to message](/core/pl/target-p)")

	// 2nd reaction within 2 minutes coalesces via UpdatePost (no 2nd DM).
	*nowPtr = t0.Add(45 * time.Second)
	p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "target-p", UserId: "r2", EmojiName: "fire"})
	require.Len(t, dmPosts, 1)
	assert.Contains(t, updatedMsg, "New reactions on your message")
	assert.Contains(t, updatedMsg, ":thumbsup: **Bob**")
	assert.Contains(t, updatedMsg, ":fire: **Carol**")
	assert.NotContains(t, updatedMsg, "secret project note")

	// 3rd reaction after >2 minutes creates a fresh dm-2.
	*nowPtr = t0.Add(3 * time.Minute)
	p.ReactionHasBeenAdded(nil, &model.Reaction{PostId: "target-p", UserId: "r3", EmojiName: "rocket"})
	require.Len(t, dmPosts, 2)
	assert.Contains(t, dmPosts[1].Message, ":rocket: **Dan**")

	// DM-only mode should not write to inbox or publish WS.
	api.AssertNotCalled(t, "PublishWebSocketEvent", mock.Anything, mock.Anything, mock.Anything)
}

func TestReactionRemovedMarksWithdrawnAndClearsUnread(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	p, api, _, _ := newTestPlugin(t, t0)

	_, err := p.store.PrependInboxItem("a1", InboxItem{
		ID:        "item-1",
		PostID:    "p1",
		ReactorID: "r1",
		EmojiName: "heart",
		Read:      false,
	})
	require.NoError(t, err)

	api.On("GetPost", "p1").Return(&model.Post{Id: "p1", UserId: "a1"}, nil)
	var wsPayload map[string]any
	api.On("PublishWebSocketEvent", WSEventInboxUpdated, mock.Anything, &model.WebsocketBroadcast{UserId: "a1"}).Run(func(args mock.Arguments) {
		wsPayload = args.Get(1).(map[string]any)
	}).Return()

	p.ReactionHasBeenRemoved(nil, &model.Reaction{PostId: "p1", UserId: "r1", EmojiName: "heart"})

	inbox, err := p.store.GetInbox("a1")
	require.NoError(t, err)
	require.Len(t, inbox.Items, 1)
	assert.True(t, inbox.Items[0].Withdrawn)
	assert.True(t, inbox.Items[0].Read)
	assert.Equal(t, 0, wsPayload["unread_count"])
}

func TestInboxFIFOCapAndConcurrency(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	p, _, _, _ := newTestPlugin(t, t0)

	// Verify FIFO cap at MaxInboxItems (50)
	for i := 0; i < 55; i++ {
		_, err := p.store.PrependInboxItem("u1", InboxItem{
			ID:        fmt.Sprintf("id-%d", i),
			PostID:    fmt.Sprintf("p-%d", i),
			CreatedAt: int64(i),
		})
		require.NoError(t, err)
	}
	inbox, err := p.store.GetInbox("u1")
	require.NoError(t, err)
	assert.Len(t, inbox.Items, MaxInboxItems)
	assert.Equal(t, "id-54", inbox.Items[0].ID)
	assert.Equal(t, "id-5", inbox.Items[49].ID)

	// Verify 12 concurrent goroutines preserve every single item without lost updates.
	const workers = 12
	var wg sync.WaitGroup
	errs := make(chan error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, prepErr := p.store.PrependInboxItem("u-concurrent", InboxItem{
				ID:        fmt.Sprintf("c-%d", idx),
				PostID:    fmt.Sprintf("cp-%d", idx),
				CreatedAt: int64(idx),
			})
			if prepErr != nil {
				errs <- prepErr
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		require.NoError(t, e)
	}
	concurrentInbox, err := p.store.GetInbox("u-concurrent")
	require.NoError(t, err)
	assert.Len(t, concurrentInbox.Items, workers)
}

func TestConcurrentBotDMBurstCoalescing(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	p, api, _, _ := newTestPlugin(t, t0)

	var dmMu sync.Mutex
	var dmPosts []*model.Post
	updateCalls := 0

	api.On("GetDirectChannel", "bot-id", "a1").Return(&model.Channel{Id: "dm-bot-a1", Type: model.ChannelTypeDirect}, nil)
	api.On("CreatePost", mock.AnythingOfType("*model.Post")).Return(
		func(post *model.Post) *model.Post {
			dmMu.Lock()
			defer dmMu.Unlock()
			cp := post.Clone()
			cp.Id = fmt.Sprintf("dm-%d", len(dmPosts)+1)
			dmPosts = append(dmPosts, cp)
			return cp.Clone()
		},
		func(post *model.Post) *model.AppError { return nil },
	)
	api.On("GetPost", "dm-1").Return(
		func(id string) *model.Post {
			dmMu.Lock()
			defer dmMu.Unlock()
			return dmPosts[0].Clone()
		},
		func(id string) *model.AppError { return nil },
	)
	api.On("UpdatePost", mock.AnythingOfType("*model.Post")).Return(
		func(post *model.Post) *model.Post {
			dmMu.Lock()
			defer dmMu.Unlock()
			updateCalls++
			dmPosts[0].Message = post.Message
			return post.Clone()
		},
		func(post *model.Post) *model.AppError { return nil },
	)

	const reactors = 6
	var wg sync.WaitGroup
	for i := 0; i < reactors; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			p.deliverBotDM(
				"a1",
				"burst-post",
				fmt.Sprintf("r-%d", idx),
				fmt.Sprintf("User%d", idx),
				"thumbsup",
				"#general",
				"hello burst",
				"/team/pl/burst-post",
			)
		}(i)
	}
	wg.Wait()

	dmMu.Lock()
	defer dmMu.Unlock()
	require.Len(t, dmPosts, 1, "concurrent reactions must coalesce into exactly 1 DM post")
	assert.Equal(t, reactors-1, updateCalls)
	for i := 0; i < reactors; i++ {
		assert.Contains(t, dmPosts[0].Message, fmt.Sprintf("User%d", i))
	}
}

func TestBotDMMarkdownEscaping(t *testing.T) {
	msg := formatSingleDM("eyes", "Bob [fake](https://evil.example)", "#ops*chan*", "Check ![x](https://evil.example) _now_", "/team/pl/p1")
	assert.NotContains(t, msg, "[fake](https://evil.example)")
	assert.NotContains(t, msg, "![x](https://evil.example)")
	assert.Contains(t, msg, `\[fake\]\(https://evil.example\)`)
	assert.Contains(t, msg, `#ops\*chan\*`)
	assert.Contains(t, msg, `\!\[x\]\(https://evil.example\)`)
	assert.Contains(t, msg, `\_now\_`)
	assert.Contains(t, msg, "[Jump to message](/team/pl/p1)")
}

func TestOnActivateUsesBundleRelativeAvatarPath(t *testing.T) {
	tmpBundle := t.TempDir()
	assetsDir := filepath.Join(tmpBundle, "assets")
	require.NoError(t, os.MkdirAll(assetsDir, 0o755))
	fakePNG := []byte("fake-png-bytes")
	require.NoError(t, os.WriteFile(filepath.Join(assetsDir, "bot-avatar.png"), fakePNG, 0o644))

	api := &plugintest.API{}
	kv := newMemoryKV()
	kv.attach(api)
	api.On("GetServerVersion").Return("12.1.1")
	api.On("KVDelete", mock.AnythingOfType("string")).Return(nil)
	api.On("GetBundlePath").Return(tmpBundle, nil)
	api.On("EnsureBotUser", mock.AnythingOfType("*model.Bot")).Return("new-bot-id", nil)
	api.On("SetProfileImage", "new-bot-id", fakePNG).Return(nil)

	p := &Plugin{}
	p.SetAPI(api)
	require.NoError(t, p.OnActivate())
	assert.Equal(t, "new-bot-id", p.botUserID)
	api.AssertCalled(t, "SetProfileImage", "new-bot-id", fakePNG)
}

func TestServeHTTPUnavailableWhenStoreNil(t *testing.T) {
	p := &Plugin{}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/inbox", nil)
	req.Header.Set("Mattermost-User-Id", "user-a")
	p.ServeHTTP(nil, rec, req)
	assert.Equal(t, http.StatusServiceUnavailable, rec.Code)
}

func TestHTTPTestNotificationModesAndCooldown(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)

	t.Run("in_app mode and 5s cooldown", func(t *testing.T) {
		p, api, _, _ := newTestPlugin(t, t0)
		api.On("GetPreferencesForUser", "u-inapp").Return([]model.Preference{}, nil)
		api.On("PublishWebSocketEvent", WSEventReactionNotified, mock.Anything, &model.WebsocketBroadcast{UserId: "u-inapp"}).Return()

		// Auth & CSRF guards
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/api/v1/inbox/test", nil)
		p.ServeHTTP(nil, rec, req)
		assert.Equal(t, http.StatusUnauthorized, rec.Code)

		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodPost, "/api/v1/inbox/test", nil)
		req.Header.Set("Mattermost-User-Id", "u-inapp")
		p.ServeHTTP(nil, rec, req)
		assert.Equal(t, http.StatusForbidden, rec.Code)

		// First test succeeds
		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodPost, "/api/v1/inbox/test", nil)
		req.Header.Set("Mattermost-User-Id", "u-inapp")
		req.Header.Set("X-Requested-With", "XMLHttpRequest")
		p.ServeHTTP(nil, rec, req)
		assert.Equal(t, http.StatusOK, rec.Code)
		var res TestNotificationResult
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &res))
		assert.True(t, res.SentInApp)
		assert.False(t, res.SentDM)
		assert.Equal(t, 1, res.UnreadCount)
		require.Len(t, res.Items, 1)
		assert.True(t, res.Items[0].IsTest)
		assert.Equal(t, "", res.Items[0].Permalink)
		api.AssertNotCalled(t, "CreatePost", mock.Anything)
		api.AssertNumberOfCalls(t, "PublishWebSocketEvent", 1)

		// Immediate second call hits 429 cooldown
		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodPost, "/api/v1/inbox/test", nil)
		req.Header.Set("Mattermost-User-Id", "u-inapp")
		req.Header.Set("X-Requested-With", "XMLHttpRequest")
		p.ServeHTTP(nil, rec, req)
		assert.Equal(t, http.StatusTooManyRequests, rec.Code)
		assert.Equal(t, "5", rec.Header().Get("Retry-After"))
	})

	t.Run("dm only mode respects privacy mode", func(t *testing.T) {
		p, api, _, _ := newTestPlugin(t, t0)
		api.On("GetPreferencesForUser", "u-dm").Return([]model.Preference{
			makePref(PrefDeliveryMode, DeliveryDM),
			makePref(PrefShowSnippet, SnippetHide),
		}, nil)
		api.On("GetDirectChannel", "bot-id", "u-dm").Return(&model.Channel{Id: "dm-1"}, nil)
		var dmMsg string
		api.On("CreatePost", mock.AnythingOfType("*model.Post")).Return(
			func(post *model.Post) *model.Post {
				dmMsg = post.Message
				cp := post.Clone()
				cp.Id = "dm-test-1"
				return cp
			},
			func(post *model.Post) *model.AppError { return nil },
		)

		res, err := p.sendTestNotification("u-dm")
		require.NoError(t, err)
		assert.False(t, res.SentInApp)
		assert.True(t, res.SentDM)
		assert.Equal(t, 0, res.UnreadCount)
		assert.Contains(t, dmMsg, "(Test)")
		assert.NotContains(t, dmMsg, "Jump to message")
		assert.NotContains(t, dmMsg, "sample reaction notification")
		api.AssertNotCalled(t, "PublishWebSocketEvent", mock.Anything, mock.Anything, mock.Anything)
	})

	t.Run("both mode delivers inbox and bot dm", func(t *testing.T) {
		p, api, _, _ := newTestPlugin(t, t0)
		api.On("GetPreferencesForUser", "u-both").Return([]model.Preference{
			makePref(PrefDeliveryMode, DeliveryBoth),
		}, nil)
		api.On("PublishWebSocketEvent", WSEventReactionNotified, mock.Anything, &model.WebsocketBroadcast{UserId: "u-both"}).Return()
		api.On("GetDirectChannel", "bot-id", "u-both").Return(&model.Channel{Id: "dm-both"}, nil)
		api.On("CreatePost", mock.AnythingOfType("*model.Post")).Return(&model.Post{Id: "dm-both-1"}, nil)

		res, err := p.sendTestNotification("u-both")
		require.NoError(t, err)
		assert.True(t, res.SentInApp)
		assert.True(t, res.SentDM)
		assert.Equal(t, 1, res.UnreadCount)
	})

	t.Run("off mode returns guidance without sending", func(t *testing.T) {
		p, api, _, _ := newTestPlugin(t, t0)
		api.On("GetPreferencesForUser", "u-off").Return([]model.Preference{
			makePref(PrefDeliveryMode, DeliveryOff),
		}, nil)

		res, err := p.sendTestNotification("u-off")
		require.NoError(t, err)
		assert.False(t, res.SentInApp)
		assert.False(t, res.SentDM)
		assert.Contains(t, res.Message, "currently off")
		api.AssertNotCalled(t, "CreatePost", mock.Anything)
		api.AssertNotCalled(t, "PublishWebSocketEvent", mock.Anything, mock.Anything, mock.Anything)
	})
}

func TestHTTPAuthCSRFAndUserIsolation(t *testing.T) {
	t0 := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	p, api, _, _ := newTestPlugin(t, t0)
	api.On("GetPreferencesForUser", "user-a").Return([]model.Preference{}, nil)
	api.On("GetPreferencesForUser", "user-b").Return([]model.Preference{}, nil)
	api.On("PublishWebSocketEvent", WSEventInboxUpdated, mock.Anything, mock.Anything).Return()

	_, err := p.store.PrependInboxItem("user-a", InboxItem{ID: "item-a", PostID: "p-a", Read: false})
	require.NoError(t, err)
	_, err = p.store.PrependInboxItem("user-b", InboxItem{ID: "item-b", PostID: "p-b", Read: false})
	require.NoError(t, err)

	// Unauthenticated -> 401
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/inbox", nil)
	p.ServeHTTP(nil, rec, req)
	assert.Equal(t, http.StatusUnauthorized, rec.Code)

	// Missing X-Requested-With on POST -> 403
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/inbox/clear", nil)
	req.Header.Set("Mattermost-User-Id", "user-a")
	p.ServeHTTP(nil, rec, req)
	assert.Equal(t, http.StatusForbidden, rec.Code)

	// User A sees only User A's items
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/v1/inbox", nil)
	req.Header.Set("Mattermost-User-Id", "user-a")
	p.ServeHTTP(nil, rec, req)
	assert.Equal(t, http.StatusOK, rec.Code)
	var body struct {
		Items       []InboxItem `json:"items"`
		UnreadCount int         `json:"unread_count"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Len(t, body.Items, 1)
	assert.Equal(t, "item-a", body.Items[0].ID)
	assert.Equal(t, 1, body.UnreadCount)

	// User B tries to mark User A's item read -> User A unaffected
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/inbox/read", bytes.NewBufferString(`{"id":"item-a"}`))
	req.Header.Set("Mattermost-User-Id", "user-b")
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	p.ServeHTTP(nil, rec, req)
	assert.Equal(t, http.StatusOK, rec.Code)
	inboxA, _ := p.store.GetInbox("user-a")
	assert.False(t, inboxA.Items[0].Read)

	// User A marks all read
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/inbox/read", bytes.NewBufferString(`{"all":true}`))
	req.Header.Set("Mattermost-User-Id", "user-a")
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	p.ServeHTTP(nil, rec, req)
	assert.Equal(t, http.StatusOK, rec.Code)
	inboxA, _ = p.store.GetInbox("user-a")
	assert.True(t, inboxA.Items[0].Read)

	// User A clears inbox -> User B unaffected
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/inbox/clear", nil)
	req.Header.Set("Mattermost-User-Id", "user-a")
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	p.ServeHTTP(nil, rec, req)
	assert.Equal(t, http.StatusOK, rec.Code)
	inboxA, _ = p.store.GetInbox("user-a")
	inboxB, _ := p.store.GetInbox("user-b")
	assert.Empty(t, inboxA.Items)
	assert.Len(t, inboxB.Items, 1)
}
