// Package httpapi exposes the REST API (/api/v1) and health endpoints.
package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"net/netip"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"invenio/backend/internal/auth"
	"invenio/backend/internal/inventory"
	"invenio/backend/internal/secrets"
	"invenio/backend/internal/vault"
	"invenio/backend/internal/version"
)

// SchemaChecker reports the applied schema version. Implemented by the
// database in production and by fakes in tests.
type SchemaChecker interface {
	Ping(ctx context.Context) error
	SchemaVersion(ctx context.Context) (int64, error)
}

type Deps struct {
	Log                   *slog.Logger
	DB                    SchemaChecker
	ExpectedSchemaVersion int64
	DisplayTimezone       string
	Environment           string

	// Auth and Pool are nil only in unit tests of health endpoints; the
	// authenticated API is not mounted then.
	Auth           *auth.Service
	Pool           *pgxpool.Pool
	AllowedOrigins []string
	TrustedProxies []netip.Prefix
	// VaultKey seals BMC passwords for the credential vault with its public
	// key; the API can never open them (ADR-0018).
	VaultKey secrets.KeyWrapper
	Vault    *vault.Client
	// Shutdown ends open event streams when the process stops; nil: never.
	Shutdown context.Context
}

type api struct {
	d           Deps
	inv         *inventory.Service
	loginIP     *limiter
	mfaAttempts *limiter
	sensitive   *limiter
	hub         *eventHub
}

func NewRouter(d Deps) http.Handler {
	r := chi.NewRouter()
	r.Use(requestID, securityHeaders, recoverer(d.Log), accessLog(d.Log))

	r.Get("/health/live", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	r.Get("/health/ready", readyHandler(d))

	a := &api{
		d:           d,
		inv:         inventory.NewService(d.Pool),
		loginIP:     newLimiter(10, time.Minute),
		mfaAttempts: newLimiter(5, 15*time.Minute),
		sensitive:   newLimiter(10, 15*time.Minute),
		hub:         newEventHub(d.Pool, d.Log),
	}

	r.Route("/api/v1", func(api chi.Router) {
		api.Get("/meta", metaHandler(d))
		if d.Auth != nil {
			a.mount(api)
		}
		api.NotFound(func(w http.ResponseWriter, r *http.Request) {
			WriteError(w, r, http.StatusNotFound, "not_found", "The requested resource does not exist.", nil)
		})
		api.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
			WriteError(w, r, http.StatusMethodNotAllowed, "method_not_allowed", "The method is not allowed for this resource.", nil)
		})
	})
	return r
}

type readyResponse struct {
	Status                string `json:"status"`
	Database              string `json:"database"`
	SchemaVersion         int64  `json:"schema_version"`
	ExpectedSchemaVersion int64  `json:"expected_schema_version"`
}

func readyHandler(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		resp := readyResponse{Status: "not_ready", Database: "unavailable", ExpectedSchemaVersion: d.ExpectedSchemaVersion}
		if d.DB == nil || d.DB.Ping(ctx) != nil {
			writeJSON(w, http.StatusServiceUnavailable, resp)
			return
		}
		resp.Database = "ok"
		v, err := d.DB.SchemaVersion(ctx)
		if err != nil {
			resp.Database = "schema_unknown"
			writeJSON(w, http.StatusServiceUnavailable, resp)
			return
		}
		resp.SchemaVersion = v
		if v < d.ExpectedSchemaVersion {
			resp.Database = "schema_outdated"
			writeJSON(w, http.StatusServiceUnavailable, resp)
			return
		}
		resp.Status = "ready"
		writeJSON(w, http.StatusOK, resp)
	}
}

type metaResponse struct {
	APIVersion      string `json:"api_version"`
	AppVersion      string `json:"app_version"`
	Environment     string `json:"environment"`
	DisplayTimezone string `json:"display_timezone"`
	ServerTime      string `json:"server_time"`
}

func metaHandler(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, metaResponse{
			APIVersion:      "v1",
			AppVersion:      version.Version,
			Environment:     d.Environment,
			DisplayTimezone: d.DisplayTimezone,
			ServerTime:      time.Now().UTC().Format(time.RFC3339),
		})
	}
}

func (a *api) mount(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(a.checkOrigin, a.loadSession)

		r.Post("/auth/login", a.login)

		// Reachable with a partial session (MFA pending or password change due).
		r.Group(func(r chi.Router) {
			r.Use(a.requireSession)
			r.Get("/auth/me", a.me)
			r.Post("/auth/logout", a.logout)
			r.Post("/auth/mfa/verify", a.mfaVerify)
			r.Post("/auth/password", a.changePassword)
			r.Post("/auth/mfa/totp/setup", a.totpSetup)
			r.Post("/auth/mfa/totp/confirm", a.totpConfirm)
		})

		// Everything else needs a complete session.
		r.Group(func(r chi.Router) {
			r.Use(a.requireSession, a.requireComplete)
			r.Post("/auth/reauth", a.reauth)

			r.Get("/sites", a.listSites)
			r.Get("/sites/{siteID}", a.getSite)
			r.Patch("/sites/{siteID}", a.updateSite)
			r.With(a.requireGlobal(auth.PermInventoryWrite)).Post("/sites", a.createSite)

			r.Get("/audit", a.listAudit)

			r.Get("/rooms", a.listRooms)
			r.Post("/rooms", a.createRoom)
			r.Patch("/rooms/{roomID}", a.updateRoom)
			r.Get("/racks", a.listRacks)
			r.Post("/racks", a.createRack)
			r.Get("/racks/{rackID}", a.getRack)
			r.Patch("/racks/{rackID}", a.updateRack)
			r.Get("/racks/{rackID}/elevation", a.rackElevation)
			r.Post("/racks/{rackID}/reservations", a.createReservation)
			r.Post("/racks/{rackID}/reservations/{reservationID}/release", a.releaseReservation)
			r.Get("/racks/{rackID}/placement-history", a.rackPlacementHistory)

			r.Get("/manufacturers", a.listManufacturers)
			r.Get("/device-types", a.listDeviceTypes)
			r.Get("/device-types/{typeID}", a.getDeviceType)
			r.With(a.requireGlobal(auth.PermInventoryWrite)).Post("/device-types", a.createDeviceType)
			r.With(a.requireGlobal(auth.PermInventoryWrite)).Patch("/device-types/{typeID}", a.updateDeviceType)

			r.Get("/devices", a.listDevices)
			r.Post("/devices", a.createDevice)
			r.Post("/devices/bulk", a.createDevices)
			r.Get("/devices/{deviceID}", a.getDevice)
			r.Patch("/devices/{deviceID}", a.updateDevice)
			r.Post("/devices/{deviceID}/archive", a.archiveDevice)
			r.Post("/devices/{deviceID}/placements", a.placeDevice)
			r.Post("/devices/{deviceID}/release-placement", a.releasePlacement)
			r.Get("/devices/{deviceID}/placement-history", a.devicePlacementHistory)
			r.Post("/devices/{deviceID}/hostname", a.setDeviceHostname)
			r.Post("/devices/{deviceID}/status", a.setDeviceStatus)
			r.Post("/devices/{deviceID}/site", a.changeDeviceSite)
			r.Get("/devices/{deviceID}/history", a.deviceHistory)

			r.Get("/devices/{deviceID}/interfaces", a.listDeviceInterfaces)
			r.Post("/devices/{deviceID}/interfaces", a.createInterface)
			r.Post("/devices/{deviceID}/interfaces/apply-template", a.applyInterfaceTemplates)
			r.Patch("/interfaces/{interfaceID}", a.updateInterface)
			r.Delete("/interfaces/{interfaceID}", a.deleteInterface)
			r.Put("/interfaces/{interfaceID}/vlans", a.setInterfaceVlans)

			r.Get("/bmc/management-cidrs", a.listManagementCidrs)
			r.Post("/bmc/management-cidrs", a.createManagementCidr)
			r.Delete("/bmc/management-cidrs/{cidrID}", a.deleteManagementCidr)
			r.Get("/bmc/vault", a.getVault)
			r.Get("/bmc/credentials", a.listCredentials)
			r.Post("/bmc/credentials", a.createCredential)
			r.Get("/bmc/credentials/{credentialID}", a.getCredential)
			r.Patch("/bmc/credentials/{credentialID}", a.renameCredential)
			r.Put("/bmc/credentials/{credentialID}/secret", a.replaceCredential)
			r.Post("/bmc/credentials/{credentialID}/retire", a.retireCredential)
			r.Get("/bmc/credentials/{credentialID}/access", a.credentialAccess)
			r.Get("/bmc/endpoints", a.listBmcEndpoints)
			r.Get("/bmc/endpoints/{endpointID}", a.getBmcEndpoint)
			r.Patch("/bmc/endpoints/{endpointID}", a.updateBmcEndpoint)
			r.Delete("/bmc/endpoints/{endpointID}", a.archiveBmcEndpoint)
			r.Put("/bmc/endpoints/{endpointID}/credential", a.replaceBmcCredential)
			r.Post("/bmc/endpoints/{endpointID}/test", a.testBmcEndpoint)
			r.Post("/bmc/endpoints/{endpointID}/review", a.reviewBmcEndpoint)
			r.Put("/bmc/endpoints/{endpointID}/monitoring", a.setBmcMonitoring)
			r.Get("/bmc/jobs/{jobID}", a.getBmcJob)
			r.Post("/bmc/imports", a.createBmcImport)
			r.Get("/bmc/imports/{importID}", a.getBmcImport)
			r.Delete("/bmc/imports/{importID}", a.cancelBmcImport)
			r.Post("/bmc/imports/{importID}/commit", a.commitBmcImport)
			r.Get("/devices/{deviceID}/bmc", a.getDeviceBmc)
			r.Post("/devices/{deviceID}/bmc", a.createDeviceBmc)
			r.Get("/devices/{deviceID}/monitoring", a.getDeviceMonitoring)
			r.Post("/devices/{deviceID}/monitoring/sync", a.syncDeviceMonitoring)
			r.Get("/devices/{deviceID}/components", a.listDeviceComponents)
			r.Get("/devices/{deviceID}/component-changes", a.listComponentChanges)
			r.Get("/devices/{deviceID}/events", a.listDeviceEvents)
			r.Get("/devices/{deviceID}/power-transitions", a.listPowerTransitions)
			r.Get("/monitoring/events", a.listMonitoringEvents)
			r.Get("/monitoring/health", a.listMonitoringHealth)
			r.Get("/monitoring/collector", a.getCollectorStatus)
			r.Get("/monitoring/power", a.getMonitoringPower)
			r.With(a.requireGlobal(auth.PermSystemRead)).Get("/system/status", a.getSystemStatus)
			r.With(a.requireGlobal(auth.PermSystemManage)).Post("/system/notifications/test", a.testNotification)
			r.With(a.requireGlobal(auth.PermSystemManage)).Get("/system/notifications/test/{notificationID}", a.getTestNotification)
			r.Get("/monitoring/power/history", a.getPowerHistory)
			r.Get("/monitoring/current/history", a.getCurrentHistory)
			r.Get("/reports/energy", a.getEnergyReport)
			r.Get("/reports/current", a.getCurrentReport)
			r.Get("/devices/{deviceID}/metrics", a.getDeviceMetrics)
			r.Get("/overview", a.getOverview)
			r.Get("/events/stream", a.streamEvents)
			r.Get("/alerts", a.listAlerts)
			r.Get("/alerts/{alertID}", a.getAlert)
			r.Post("/alerts/{alertID}/ack", a.ackAlert)
			r.Post("/alerts/{alertID}/resolve", a.resolveAlert)
			r.Get("/maintenance-windows", a.listMaintenanceWindows)
			r.Post("/maintenance-windows", a.createMaintenanceWindow)
			r.Post("/maintenance-windows/{windowID}/end", a.endMaintenanceWindow)

			r.Get("/part-types", a.listPartTypes)
			r.With(a.requireGlobal(auth.PermInventoryWrite)).Post("/part-types", a.createPartType)
			r.With(a.requireGlobal(auth.PermInventoryWrite)).Patch("/part-types/{partTypeID}", a.updatePartType)
			r.With(a.requireGlobal(auth.PermInventoryWrite)).Delete("/part-types/{partTypeID}", a.deletePartType)
			r.Get("/vendors", a.listVendors)
			r.With(a.requireGlobal(auth.PermInventoryWrite)).Post("/vendors", a.createVendor)
			r.With(a.requireGlobal(auth.PermInventoryWrite)).Patch("/vendors/{vendorID}", a.updateVendor)
			r.With(a.requireGlobal(auth.PermInventoryWrite)).Delete("/vendors/{vendorID}", a.deleteVendor)
			r.Get("/parts", a.listParts)
			r.Post("/parts", a.createParts)
			r.Get("/parts/{partID}", a.getPart)
			r.Patch("/parts/{partID}", a.updatePart)
			r.Post("/parts/{partID}/move", a.movePartTo)
			r.Post("/parts/{partID}/replace", a.replacePart)
			r.Get("/parts/{partID}/history", a.partHistory)

			r.Get("/ipam/vrfs", a.listVrfs)
			r.Post("/ipam/vrfs", a.createVrf)
			r.Patch("/ipam/vrfs/{vrfID}", a.updateVrf)
			r.Delete("/ipam/vrfs/{vrfID}", a.deleteVrf)
			r.Get("/ipam/prefixes", a.listPrefixes)
			r.Post("/ipam/prefixes", a.createPrefix)
			r.Get("/ipam/prefixes/{prefixID}", a.getPrefix)
			r.Patch("/ipam/prefixes/{prefixID}", a.updatePrefix)
			r.Delete("/ipam/prefixes/{prefixID}", a.deletePrefix)
			r.Get("/ipam/prefixes/{prefixID}/utilization", a.prefixUtilization)
			r.Get("/ipam/prefixes/{prefixID}/available", a.listAvailable)
			r.Post("/ipam/prefixes/{prefixID}/allocate", a.allocateAddress)
			r.Get("/ipam/addresses", a.listAddresses)
			r.Post("/ipam/addresses", a.createAddress)
			r.Get("/ipam/addresses/{addressID}", a.getAddress)
			r.Patch("/ipam/addresses/{addressID}", a.updateAddress)
			r.Delete("/ipam/addresses/{addressID}", a.deleteAddress)
			r.Get("/ipam/vlans", a.listVlans)
			r.Post("/ipam/vlans", a.createVlan)
			r.Get("/ipam/vlans/{vlanID}", a.getVlan)
			r.Patch("/ipam/vlans/{vlanID}", a.updateVlan)
			r.Delete("/ipam/vlans/{vlanID}", a.deleteVlan)

			r.Get("/cables", a.listCables)
			r.Post("/cables", a.createCable)
			r.Get("/cables/{cableID}", a.getCable)
			r.Patch("/cables/{cableID}", a.updateCable)
			r.Delete("/cables/{cableID}", a.deleteCable)

			r.Post("/imports/inventory", a.stageInventoryImport)
			r.Get("/imports/{importID}", a.getInventoryImport)
			r.Post("/imports/{importID}/commit", a.commitInventoryImport)

			r.Group(func(r chi.Router) {
				r.Use(a.requireGlobal(auth.PermUsersManage))
				r.Get("/roles", a.listRoles)
				r.Get("/users", a.listUsers)
				r.Post("/users", a.createUser)
				r.Get("/users/{userID}", a.getUser)
				r.Post("/users/{userID}/password", a.resetUserPassword)
				r.Post("/users/{userID}/disable", a.setUserDisabled(true))
				r.Post("/users/{userID}/enable", a.setUserDisabled(false))
				r.Post("/users/{userID}/grants", a.grantRole)
				r.Delete("/users/{userID}/grants/{grantID}", a.revokeRole)
			})
		})
	})
}
