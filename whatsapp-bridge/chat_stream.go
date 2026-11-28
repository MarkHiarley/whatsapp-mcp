package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// handleTenantChatStream streams new messages of one chat over SSE.
//
// The cursor is the SQLite rowid of the last message. EventSource sends it
// back as Last-Event-ID on reconnect, so the server can replay everything
// that arrived while the connection was down.
func (a *tenantAPI) handleTenantChatStream(w http.ResponseWriter, r *http.Request, p principal) {
	rt, ok := a.runtimeFor(w, p, r.PathValue("tenant"))
	if !ok {
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	chatJID := strings.TrimSpace(r.PathValue("jid"))
	if chatJID == "" {
		writeAPIError(w, http.StatusBadRequest, "INVALID_REQUEST", "Chat JID is required")
		return
	}

	after, err := parseChatCursor(r)
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_REQUEST", "Invalid event cursor")
		return
	}
	if after == 0 {
		if err := rt.store.db.QueryRow(
			"SELECT COALESCE(MAX(rowid), 0) FROM messages WHERE chat_jid = ?", chatJID,
		).Scan(&after); err != nil {
			writeAPIError(w, http.StatusInternalServerError, "INTERNAL_ERROR", err.Error())
			return
		}
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeAPIError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Streaming unsupported")
		return
	}

	headers := w.Header()
	headers.Set("Content-Type", "text/event-stream; charset=utf-8")
	headers.Set("Cache-Control", "no-cache, no-transform")
	headers.Set("Connection", "keep-alive")
	headers.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	poll := time.NewTicker(time.Second)
	defer poll.Stop()
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			if _, err := fmt.Fprint(w, ": keep-alive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case <-poll.C:
			next, wrote, err := writeChatEvents(w, rt.store, chatJID, after)
			if err != nil {
				return
			}
			if wrote {
				flusher.Flush()
			}
			after = next
		}
	}
}

func parseChatCursor(r *http.Request) (int64, error) {
	raw := strings.TrimSpace(r.Header.Get("Last-Event-ID"))
	if raw == "" {
		raw = strings.TrimSpace(r.URL.Query().Get("after"))
	}
	if raw == "" {
		return 0, nil
	}
	value, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || value < 0 {
		return 0, fmt.Errorf("invalid cursor")
	}
	return value, nil
}

// writeChatEvents emits at most one batch and returns the newest rowid seen.
func writeChatEvents(w http.ResponseWriter, store *MessageStore, chatJID string, after int64) (int64, bool, error) {
	rows, err := store.db.Query(`
		SELECT rowid, id, chat_jid, sender, content, timestamp, is_from_me, media_type, filename
		FROM messages
		WHERE chat_jid = ? AND rowid > ?
		ORDER BY rowid ASC
		LIMIT 100
	`, chatJID, after)
	if err != nil {
		return after, false, err
	}
	defer rows.Close()

	wrote := false
	cursor := after
	for rows.Next() {
		var item messageListItem
		var rowID int64
		var mediaType, filename sql.NullString
		if err := rows.Scan(&rowID, &item.ID, &item.ChatJID, &item.Sender, &item.Content,
			&item.Timestamp, &item.IsFromMe, &mediaType, &filename); err != nil {
			return cursor, wrote, err
		}
		item.MediaType = mediaType.String
		item.Filename = filename.String
		body, err := json.Marshal(item)
		if err != nil {
			return cursor, wrote, err
		}
		if _, err := fmt.Fprintf(w, "id: %d\nevent: message\ndata: %s\n\n", rowID, body); err != nil {
			return cursor, wrote, err
		}
		cursor = rowID
		wrote = true
	}
	if err := rows.Err(); err != nil {
		return cursor, wrote, err
	}
	return cursor, wrote, nil
}
