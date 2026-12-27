// SPDX-License-Identifier: GPL-3.0-or-later

package httpapi

import (
	"encoding/hex"
	"net/http"

	"github.com/rehuony/sing-box-panel/internal/nodeapi"
)

func (handler *Handler) hostNetwork(w http.ResponseWriter, request *http.Request) {
	handler.sendHostNetwork(w, request, &nodeapi.Command_GetHostNetwork{GetHostNetwork: &nodeapi.GetHostNetwork{}})
}

func (handler *Handler) previewHostNetwork(w http.ResponseWriter, request *http.Request) {
	var body struct {
		Tun    *bool                 `json:"tun"`
		Kernel *nodeapi.KernelPolicy `json:"kernel"`
	}
	if !decodeStrictRequest(w, request, 4096, &body) {
		return
	}
	input := &nodeapi.PreviewHostNetwork{}
	switch {
	case body.Tun != nil && body.Kernel == nil:
		input.Desired = &nodeapi.PreviewHostNetwork_Tun{Tun: *body.Tun}
	case body.Tun == nil && body.Kernel != nil:
		input.Desired = &nodeapi.PreviewHostNetwork_Kernel{Kernel: body.Kernel}
	default:
		writeProblem(w, request, http.StatusUnprocessableEntity, "host_network_invalid", "Invalid host network change", "Preview either TUN or a complete kernel policy.")
		return
	}
	handler.sendHostNetwork(w, request, &nodeapi.Command_PreviewHostNetwork{PreviewHostNetwork: input})
}

func hostNetworkTransition(action string) routeHandler {
	return func(handler *Handler, w http.ResponseWriter, request *http.Request) {
		var body struct {
			PlanID string `json:"plan_id"`
		}
		if !decodeStrictRequest(w, request, 256, &body) {
			return
		}
		if value, err := hex.DecodeString(body.PlanID); err != nil || len(value) != 16 {
			writeProblem(w, request, http.StatusUnprocessableEntity, "host_network_invalid", "Invalid host network plan", "Use a plan issued by this node.")
			return
		}
		if action == "apply" {
			handler.sendHostNetwork(w, request, &nodeapi.Command_ApplyHostNetwork{ApplyHostNetwork: &nodeapi.ApplyHostNetwork{PlanId: body.PlanID}})
			return
		}
		handler.sendHostNetwork(w, request, &nodeapi.Command_ResolveHostNetwork{ResolveHostNetwork: &nodeapi.ResolveHostNetwork{PlanId: body.PlanID, Confirm: action == "confirm"}})
	}
}

func (handler *Handler) sendHostNetwork(w http.ResponseWriter, r *http.Request, body nodeapi.CommandBody) {
	w.Header().Set("Cache-Control", "no-store")
	view, err := handler.services.Fleet.HostNetwork(r.Context(), requestNodeID(r), body)
	if err != nil {
		writeNodeProblem(w, r, "host_network_failed", err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}
