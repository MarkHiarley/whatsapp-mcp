package main

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestChatStreamEmitsNewMessages(t *testing.T) {
	manager, _ := newTestManagerWithAdmin(t, "admin-test-token")
	rt := attachTestRuntime(t, manager, LegacyTenantID, TenantDisconnected)
	handler := newTenantRESTHandler(manager)
	server := httptest.NewServer(handler)
	defer server.Close()

	chatJID := "5511999999999@s.whatsapp.net"
	if err := rt.store.StoreChat(chatJID, "Contato", time.Now().UTC()); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet,
		server.URL+"/api/v1/tenants/default/chats/"+chatJID+"/stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Authorization", "Bearer admin-test-token")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("stream status = %d", response.StatusCode)
	}
	if contentType := response.Header.Get("Content-Type"); !strings.HasPrefix(contentType, "text/event-stream") {
		t.Fatalf("content-type = %q", contentType)
	}

	if _, err := rt.store.StoreMessage(StoredMessage{
		ID: "stream-1", ChatJID: chatJID, Sender: "5511999999999", Content: "oi no stream",
		Timestamp: time.Now().UTC(),
	}, nil); err != nil {
		t.Fatal(err)
	}

	scanner := bufio.NewScanner(response.Body)
	event, data := "", ""
	deadline := time.After(4 * time.Second)
	lines := make(chan string, 8)
	go func() {
		for scanner.Scan() {
			lines <- scanner.Text()
		}
		close(lines)
	}()

	for {
		select {
		case <-deadline:
			t.Fatal("timed out waiting for SSE message")
		case line, ok := <-lines:
			if !ok {
				t.Fatal("stream closed before the message")
			}
			switch {
			case strings.HasPrefix(line, "event: "):
				event = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				data = strings.TrimPrefix(line, "data: ")
			case line == "" && data != "":
				if event != "message" {
					t.Fatalf("event = %q, want message", event)
				}
				var message messageListItem
				if err := json.Unmarshal([]byte(data), &message); err != nil {
					t.Fatal(err)
				}
				if message.ID != "stream-1" || message.Content != "oi no stream" {
					t.Fatalf("unexpected streamed message: %+v", message)
				}
				return
			}
		}
	}
}
