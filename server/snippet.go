package main

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/mattermost/mattermost/server/public/model"
)

const maxSnippetRunes = 140

// BuildPostSnippet returns a single-line plain-text preview truncated cleanly on UTF-8 rune boundaries.
// Returns an empty string when showSnippet is false (privacy mode).
func BuildPostSnippet(post *model.Post, showSnippet bool) string {
	if !showSnippet || post == nil {
		return ""
	}
	raw := strings.TrimSpace(post.Message)
	if raw == "" {
		if len(post.FileIds) > 0 {
			return "[Attachment]"
		}
		return "[Message]"
	}

	// Strip common leading markdown heading / blockquote markers on the first line.
	lines := strings.Split(raw, "\n")
	cleanedParts := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		for strings.HasPrefix(line, ">") {
			line = strings.TrimSpace(strings.TrimPrefix(line, ">"))
		}
		if len(cleanedParts) == 0 {
			line = strings.TrimLeft(line, "#")
			line = strings.TrimSpace(line)
		}
		if line != "" {
			cleanedParts = append(cleanedParts, line)
		}
	}
	collapsed := strings.Join(cleanedParts, " ")

	// Collapse consecutive whitespace runs into single spaces and drop control chars.
	var b strings.Builder
	b.Grow(len(collapsed))
	prevSpace := false
	for _, r := range collapsed {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			if !prevSpace && b.Len() > 0 {
				b.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		b.WriteRune(r)
		prevSpace = false
	}
	out := strings.TrimSpace(b.String())
	if out == "" {
		if len(post.FileIds) > 0 {
			return "[Attachment]"
		}
		return "[Message]"
	}

	if utf8.RuneCountInString(out) > maxSnippetRunes {
		runes := []rune(out)
		return strings.TrimSpace(string(runes[:maxSnippetRunes-3])) + "..."
	}
	return out
}

// EscapeMarkdownInline neutralizes control characters and Markdown formatting/link syntax
// so untrusted user or channel text cannot spoof links or formatting inside Bot DMs.
func EscapeMarkdownInline(raw string) string {
	if raw == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(raw))
	prevSpace := false
	for _, r := range raw {
		if unicode.IsControl(r) || r == '\r' || r == '\n' || r == '\t' {
			if !prevSpace && b.Len() > 0 {
				b.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		if unicode.IsSpace(r) {
			if !prevSpace && b.Len() > 0 {
				b.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		switch r {
		case '\\', '`', '*', '_', '[', ']', '(', ')', '!', '<', '>', '~', '|':
			b.WriteByte('\\')
		}
		b.WriteRune(r)
		prevSpace = false
	}
	return strings.TrimSpace(b.String())
}

// SanitizeBlockquote escapes snippet text for safe single-line Markdown blockquote rendering.
func SanitizeBlockquote(snippet string) string {
	return EscapeMarkdownInline(snippet)
}

// FormatDisplayName resolves a readable name for a Mattermost user.
func FormatDisplayName(user *model.User) string {
	if user == nil {
		return "Someone"
	}
	full := strings.TrimSpace(strings.TrimSpace(user.FirstName) + " " + strings.TrimSpace(user.LastName))
	if full != "" {
		return full
	}
	if nick := strings.TrimSpace(user.Nickname); nick != "" {
		return nick
	}
	if username := strings.TrimSpace(user.Username); username != "" {
		return "@" + username
	}
	return "Someone"
}
