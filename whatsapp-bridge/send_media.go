package main

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const maxUploadBytes = 64 << 20

var uploadExt = regexp.MustCompile(`^\.[a-z0-9]{1,10}$`)

// handleTenantSendMedia accepts a browser/MCP upload and forwards it through
// the same Whatsmeow send path used by the local media_path API.
func (a *tenantAPI) handleTenantSendMedia(w http.ResponseWriter, r *http.Request, p principal) {
	rt, ok := a.runtimeFor(w, p, r.PathValue("tenant"))
	if !ok {
		return
	}
	if r.Method != http.MethodPost {
		methodNotAllowed(w)
		return
	}
	if rt.Status() != TenantConnected || rt.client == nil {
		writeAPIError(w, http.StatusServiceUnavailable, "TENANT_DISCONNECTED", "Tenant is not connected")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes+1<<20)
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_REQUEST", "Invalid multipart upload")
		return
	}
	defer r.MultipartForm.RemoveAll()

	recipient := strings.TrimSpace(r.FormValue("recipient"))
	if recipient == "" {
		writeAPIError(w, http.StatusBadRequest, "INVALID_REQUEST", "Recipient is required")
		return
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_REQUEST", "File is required")
		return
	}
	defer file.Close()
	if header.Size > maxUploadBytes {
		writeAPIError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "File exceeds 64 MiB")
		return
	}

	ext := strings.ToLower(filepath.Ext(header.Filename))
	if !uploadExt.MatchString(ext) {
		ext = ".bin"
	}
	temp, err := os.CreateTemp(rt.store.MediaDir(), "upload-*"+ext)
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not store upload")
		return
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)

	written, copyErr := io.Copy(temp, io.LimitReader(file, maxUploadBytes+1))
	closeErr := temp.Close()
	if copyErr != nil || closeErr != nil {
		writeAPIError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "Could not store upload")
		return
	}
	if written > maxUploadBytes {
		writeAPIError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", "File exceeds 64 MiB")
		return
	}
	if written == 0 {
		writeAPIError(w, http.StatusBadRequest, "INVALID_REQUEST", "File is empty")
		return
	}

	success, message := sendWhatsAppMessage(rt.client, recipient, "", tempPath)
	if !success {
		writeAPIError(w, http.StatusInternalServerError, "SEND_FAILED", message)
		return
	}
	writeEnvelope(w, http.StatusOK, SendMessageData{Message: message})
}
