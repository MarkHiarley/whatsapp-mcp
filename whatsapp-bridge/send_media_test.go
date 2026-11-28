package main

import (
	"net/http"
	"testing"
)

func TestSendMediaValidation(t *testing.T) {
	manager, _ := newTestManagerWithAdmin(t, "admin-test-token")
	token := "admin-test-token"
	attachTestRuntime(t, manager, LegacyTenantID, TenantDisconnected)
	handler := newTenantRESTHandler(manager)

	if response := doRequest(t, handler, http.MethodGet, "/api/v1/tenants/default/send-media", token, ""); response.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET send-media: got %d", response.Code)
	}
	if response := doRequest(t, handler, http.MethodPost, "/api/v1/tenants/default/send-media", token, ""); response.Code != http.StatusServiceUnavailable {
		t.Fatalf("disconnected send-media: got %d (%s)", response.Code, response.Body.String())
	}
	if response := doRequest(t, handler, http.MethodPost, "/api/v1/tenants/missing/send-media", token, ""); response.Code != http.StatusNotFound {
		t.Fatalf("missing tenant send-media: got %d (%s)", response.Code, response.Body.String())
	}
}
