import type { components } from './schema.gen'

type S = components['schemas']
export type MetaResponse = S['MetaResponse']
export type ReadyResponse = S['ReadyResponse']
export type ErrorBody = S['ErrorBody']
export type MeResponse = S['MeResponse']
export type LoginResponse = S['LoginResponse']
export type User = S['User']
export type UserDetail = S['UserDetail']
export type Role = S['Role']
export type Site = S['Site']
export type AuditEvent = S['AuditEvent']
export type Room = S['Room']
export type Rack = S['Rack']
export type RackElevation = S['RackElevation']
export type ElevationPlacement = S['ElevationPlacement']
export type ElevationUnplaced = S['ElevationUnplaced']
export type Reservation = S['Reservation']
export type DeviceType = S['DeviceType']
export type InterfaceTemplate = S['InterfaceTemplate']
export type Manufacturer = S['Manufacturer']
export type Device = S['Device']
export type DevicePlacement = S['DevicePlacement']
export type PlacementHistoryEntry = S['PlacementHistoryEntry']
export type DeviceHistoryEntry = S['DeviceHistoryEntry']
export type Part = S['Part']
export type PartKind = S['PartKind']
export type PartStatus = S['PartStatus']
export type PartHistoryEntry = S['PartHistoryEntry']
export type PartType = S['PartType']
export type Vendor = S['Vendor']
export interface PartFilters { q?: string; kind?: string; status?: string; site_id?: string; device_id?: string; type_id?: string; vendor_id?: string; warranty?: string; no_serial?: boolean }
export type InventoryImport = S['InventoryImport']
export type ImportRow = S['ImportRow']
export type Face = S['PlaceDeviceRequest']['face']
export type Interface = S['Interface']
export type Cable = S['Cable']
export type CableStatus = Cable['status']
export type Vrf = S['Vrf']
export type Prefix = S['Prefix']
export type PrefixUtilization = S['PrefixUtilization']
export type IpAddress = S['IpAddress']
export type Vlan = S['Vlan']
export type InterfaceVlan = S['InterfaceVlan']
export type IpamStatus = S['IpamStatus']
export type ManagementCidr = S['ManagementCidr']
export type BmcEndpoint = S['BmcEndpoint']
export type BmcJob = S['BmcJob']
export type BmcTestResult = S['BmcTestResult']
export type BmcConnectivity = S['BmcConnectivity']
export type VaultCredential = S['VaultCredential']
export type VaultAccess = S['VaultAccess']
export type VaultStatus = S['VaultStatus']
export type BmcImportBatch = S['BmcImportBatch']
export type BmcImportRow = S['BmcImportRow']
export type DeviceMonitoring = S['DeviceMonitoring']
export type Health = S['Health']
export type Freshness = S['Freshness']
export type PowerState = S['PowerState']
export type Reading = S['Reading']
export type ComponentGroups = S['ComponentGroups']
export type HardwareComponent = S['Component']
export type ComponentChange = S['ComponentChange']
export type HardwareEvent = S['HardwareEvent']
export type PowerTransition = S['PowerTransition']
export type HealthRow = S['HealthRow']
export type CollectorStatus = S['CollectorStatus']
export type SystemStatus = S['SystemStatus']
export type TestNotification = S['TestNotification']
export type Alert = S['Alert']
export type AlertDetail = S['AlertDetail']
export type MaintenanceWindow = S['MaintenanceWindow']
export type MetricSeries = S['MetricSeries']
export type SeriesInfo = S['SeriesInfo']
export type PowerGroup = S['PowerGroup']
export type PowerSummary = S['PowerSummary']
export type PowerHistory = S['PowerHistory']
export type CurrentHistory = S['CurrentHistory']
export type EnergyReport = S['EnergyReport']
export type EnergyRow = S['EnergyRow']
export type CurrentReport = S['CurrentReport']
export type CurrentRow = S['CurrentRow']
export type Overview = S['Overview']
export type Page<T> = { items: T[]; next_cursor: string | null }

/** Error carrying the stable API error code, never raw server text. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string
  readonly field?: string
  readonly details?: Record<string, unknown>

  constructor(status: number, code: string, message: string, requestId?: string, field?: string, details?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.code = code
    this.requestId = requestId
    this.field = field
    this.details = details
  }
}

// The CSRF token lives in memory only. It is reloaded from /auth/me after a
// page refresh, so nothing sensitive is kept in browser storage.
let csrfToken = ''
export function setCsrfToken(token: string) { csrfToken = token }

async function send<T>(method: string, path: string, init?: { body?: unknown; rawText?: string; form?: FormData; signal?: AbortSignal; allowStatus?: number[] }): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  // FormData sets its own multipart boundary header.
  if (init?.rawText !== undefined) headers['Content-Type'] = 'text/csv'
  else if (init?.form === undefined && init?.body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken
  let res: Response
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin', headers, signal: init?.signal,
      body: init?.form ?? (init?.rawText !== undefined ? init.rawText : init?.body === undefined ? undefined : JSON.stringify(init.body))
    })
  } catch {
    throw new ApiError(0, 'network_error', 'Unable to reach the server.')
  }
  if (res.status === 204) return undefined as T
  const body: unknown = await res.json().catch(() => null)
  if (res.ok || init?.allowStatus?.includes(res.status)) return body as T
  const err = (body as ErrorBody | null)?.error
  const field = typeof err?.details?.field === 'string' ? err.details.field : undefined
  throw new ApiError(res.status, err?.code ?? 'http_error', err?.message ?? `Request failed (HTTP ${res.status}).`, err?.request_id, field, err?.details)
}

/** A generated file with the name the server gave it. */
export async function getFile(path: string): Promise<{ blob: Blob; name: string }> {
  let res: Response
  try {
    res = await fetch(path, { credentials: 'same-origin' })
  } catch {
    throw new ApiError(0, 'network_error', 'Unable to reach the server.')
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => null) as ErrorBody | null)?.error
    throw new ApiError(res.status, err?.code ?? 'http_error', err?.message ?? `Request failed (HTTP ${res.status}).`, err?.request_id)
  }
  const name = /filename="?([^";]+)"?/.exec(res.headers.get('Content-Disposition') ?? '')?.[1]
  return { blob: await res.blob(), name: name ?? 'report.xlsx' }
}

export function getJSON<T>(path: string, init?: { signal?: AbortSignal; allowStatus?: number[] }): Promise<T> {
  return send<T>('GET', path, init)
}

const post = <T>(path: string, body?: unknown) => send<T>('POST', path, { body })
const patch = <T>(path: string, body: unknown) => send<T>('PATCH', path, { body })
const enc = encodeURIComponent
const q = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString()
  return s ? `?${s}` : ''
}

export const api = {
  meta: (signal?: AbortSignal) => getJSON<MetaResponse>('/api/v1/meta', { signal }),
  // 503 still carries a typed readiness body, so treat it as data.
  ready: (signal?: AbortSignal) => getJSON<ReadyResponse>('/health/ready', { signal, allowStatus: [503] }),

  me: (signal?: AbortSignal) => getJSON<MeResponse>('/api/v1/auth/me', { signal }),
  login: (username: string, password: string) => post<LoginResponse>('/api/v1/auth/login', { username, password }),
  logout: () => post<void>('/api/v1/auth/logout'),
  verifyMfa: (code: string) => post<{ mfa_verified: boolean }>('/api/v1/auth/mfa/verify', { code }),
  changePassword: (current_password: string, new_password: string) => post<void>('/api/v1/auth/password', { current_password, new_password }),
  setupTotp: () => post<S['TotpSetupResponse']>('/api/v1/auth/mfa/totp/setup'),
  confirmTotp: (code: string) => post<S['RecoveryCodesResponse']>('/api/v1/auth/mfa/totp/confirm', { code }),

  sites: (cursor?: string) => getJSON<Page<Site>>('/api/v1/sites' + q({ limit: '200', cursor })),
  roles: () => getJSON<{ items: Role[] }>('/api/v1/roles'),
  users: (cursor?: string) => getJSON<Page<User>>('/api/v1/users' + q({ limit: '100', cursor })),
  user: (id: string) => getJSON<UserDetail>(`/api/v1/users/${encodeURIComponent(id)}`),
  createUser: (body: S['CreateUserRequest']) => post<User>('/api/v1/users', body),
  resetPassword: (id: string, temporary_password: string) => post<void>(`/api/v1/users/${encodeURIComponent(id)}/password`, { temporary_password }),
  setDisabled: (id: string, disabled: boolean) => post<User>(`/api/v1/users/${encodeURIComponent(id)}/${disabled ? 'disable' : 'enable'}`),
  grantRole: (id: string, role_key: string, site_id: string | null) => post<{ id: string }>(`/api/v1/users/${encodeURIComponent(id)}/grants`, { role_key, site_id }),
  revokeRole: (id: string, grantId: string) => send<void>('DELETE', `/api/v1/users/${encodeURIComponent(id)}/grants/${encodeURIComponent(grantId)}`),
  audit: ({ actions, ...f }: { q?: string; from?: string; to?: string; limit: string; page: string; actions: string[] }) =>
    getJSON<S['AuditPage']>('/api/v1/audit' + q(f) + actions.map(a => '&q_action=' + enc(a)).join('')),

  createSite: (body: S['CreateSiteRequest']) => post<Site>('/api/v1/sites', body),
  updateSite: (id: string, body: S['UpdateSiteRequest']) => patch<Site>(`/api/v1/sites/${enc(id)}`, body),
  rooms: (siteId?: string, cursor?: string) => getJSON<Page<Room>>('/api/v1/rooms' + q({ limit: '200', site_id: siteId, cursor })),
  createRoom: (body: S['CreateRoomRequest']) => post<Room>('/api/v1/rooms', body),
  updateRoom: (id: string, body: S['UpdateRoomRequest']) => patch<Room>(`/api/v1/rooms/${enc(id)}`, body),

  racks: (f: { site_id?: string; room_id?: string; include_archived?: boolean }, cursor?: string) =>
    getJSON<Page<Rack>>('/api/v1/racks' + q({ limit: '50', site_id: f.site_id, room_id: f.room_id, include_archived: f.include_archived ? 'true' : undefined, cursor })),
  rack: (id: string) => getJSON<Rack>(`/api/v1/racks/${enc(id)}`),
  createRack: (body: S['CreateRackRequest']) => post<Rack>('/api/v1/racks', body),
  updateRack: (id: string, body: S['UpdateRackRequest']) => patch<Rack>(`/api/v1/racks/${enc(id)}`, body),
  elevation: (id: string) => getJSON<RackElevation>(`/api/v1/racks/${enc(id)}/elevation`),
  createReservation: (rackId: string, body: S['CreateReservationRequest']) => post<Reservation>(`/api/v1/racks/${enc(rackId)}/reservations`, body),
  releaseReservation: (rackId: string, id: string) => post<Reservation>(`/api/v1/racks/${enc(rackId)}/reservations/${enc(id)}/release`),
  rackHistory: (id: string, cursor?: string) => getJSON<Page<PlacementHistoryEntry>>(`/api/v1/racks/${enc(id)}/placement-history` + q({ limit: '50', cursor })),

  manufacturers: () => getJSON<{ items: Manufacturer[] }>('/api/v1/manufacturers'),
  deviceTypes: (cursor?: string) => getJSON<Page<DeviceType>>('/api/v1/device-types' + q({ limit: '200', cursor })),
  deviceType: (id: string) => getJSON<DeviceType>(`/api/v1/device-types/${enc(id)}`),
  createDeviceType: (body: S['CreateDeviceTypeRequest']) => post<DeviceType>('/api/v1/device-types', body),
  updateDeviceType: (id: string, body: S['UpdateDeviceTypeRequest']) => patch<DeviceType>(`/api/v1/device-types/${enc(id)}`, body),

  devices: (f: DeviceFilters, cursor?: string) => getJSON<Page<Device>>('/api/v1/devices' + q({
    limit: '50', cursor, site_id: f.site_id, category: f.category, lifecycle: f.lifecycle, q: f.q,
    unplaced: f.unplaced ? 'true' : undefined, include_archived: f.include_archived ? 'true' : undefined
  })),
  /** One numbered page with the total. */
  devicePage: (f: DeviceFilters, page: number, size: number) => getJSON<S['DevicePage']>('/api/v1/devices' + q({
    limit: String(size), page: String(page), site_id: f.site_id, category: f.category, lifecycle: f.lifecycle, q: f.q,
    unplaced: f.unplaced ? 'true' : undefined, include_archived: f.include_archived ? 'true' : undefined
  })),
  device: (id: string) => getJSON<Device>(`/api/v1/devices/${enc(id)}`),
  createDevice: (body: S['CreateDeviceRequest']) => post<Device>('/api/v1/devices', body),
  createDevices: (body: S['CreateDevicesRequest']) => post<S['CreateDevicesResult']>('/api/v1/devices/bulk', body),
  updateDevice: (id: string, body: S['UpdateDeviceRequest']) => patch<Device>(`/api/v1/devices/${enc(id)}`, body),
  archiveDevice: (id: string, body: S['ArchiveDeviceRequest']) => post<Device>(`/api/v1/devices/${enc(id)}/archive`, body),
  placeDevice: (id: string, body: S['PlaceDeviceRequest']) => post<S['PlaceDeviceResult']>(`/api/v1/devices/${enc(id)}/placements`, body),
  releasePlacement: (id: string, body: S['ReleasePlacementRequest']) => post<Device>(`/api/v1/devices/${enc(id)}/release-placement`, body),
  deviceHistory: (id: string, cursor?: string) => getJSON<Page<PlacementHistoryEntry>>(`/api/v1/devices/${enc(id)}/placement-history` + q({ limit: '50', cursor })),
  setDeviceHostname: (id: string, body: S['SetDeviceHostnameRequest']) => post<Device>(`/api/v1/devices/${enc(id)}/hostname`, body),
  setDeviceStatus: (id: string, body: S['SetDeviceStatusRequest']) => post<Device>(`/api/v1/devices/${enc(id)}/status`, body),
  changeDeviceSite: (id: string, body: S['ChangeDeviceSiteRequest']) => post<Device>(`/api/v1/devices/${enc(id)}/site`, body),
  /** Hostname, status and site changes (ADR-0017); placement moves are in deviceHistory. */
  deviceChanges: (id: string, cursor?: string) => getJSON<Page<DeviceHistoryEntry>>(`/api/v1/devices/${enc(id)}/history` + q({ limit: '50', cursor })),

  /** One numbered page of parts with the total (ADR-0026). */
  parts: (f: PartFilters, page: number, size: number) => getJSON<S['PartPage']>('/api/v1/parts' + q({
    limit: String(size), page: String(page), site_id: f.site_id, device_id: f.device_id, type_id: f.type_id, vendor_id: f.vendor_id, kind: f.kind, status: f.status, warranty: f.warranty,
    no_serial: f.no_serial ? 'true' : undefined, q: f.q
  })),
  partTypes: (cursor?: string) => getJSON<Page<PartType>>('/api/v1/part-types' + q({ limit: '200', cursor })),
  createPartType: (body: S['CreatePartTypeRequest']) => post<PartType>('/api/v1/part-types', body),
  updatePartType: (id: string, body: S['UpdatePartTypeRequest']) => patch<PartType>(`/api/v1/part-types/${enc(id)}`, body),
  deletePartType: (id: string) => send<void>('DELETE', `/api/v1/part-types/${enc(id)}`),
  vendors: (cursor?: string) => getJSON<Page<Vendor>>('/api/v1/vendors' + q({ limit: '200', cursor })),
  createVendor: (body: S['CreateVendorRequest']) => post<Vendor>('/api/v1/vendors', body),
  updateVendor: (id: string, body: S['UpdateVendorRequest']) => patch<Vendor>(`/api/v1/vendors/${enc(id)}`, body),
  deleteVendor: (id: string) => send<void>('DELETE', `/api/v1/vendors/${enc(id)}`),
  createParts: (body: S['CreatePartsRequest']) => post<S['CreatePartsResult']>('/api/v1/parts', body),
  updatePart: (id: string, body: S['UpdatePartRequest']) => patch<Part>(`/api/v1/parts/${enc(id)}`, body),
  movePart: (id: string, body: S['MovePartRequest']) => post<Part>(`/api/v1/parts/${enc(id)}/move`, body),
  replacePart: (id: string, body: S['ReplacePartRequest']) => post<S['ReplacePartResult']>(`/api/v1/parts/${enc(id)}/replace`, body),
  partHistory: (id: string, cursor?: string) => getJSON<Page<PartHistoryEntry>>(`/api/v1/parts/${enc(id)}/history` + q({ limit: '20', cursor })),

  interfaces: (deviceId: string) => getJSON<Page<Interface>>(`/api/v1/devices/${enc(deviceId)}/interfaces`),
  createInterface: (deviceId: string, body: S['CreateInterfaceRequest']) => post<Interface>(`/api/v1/devices/${enc(deviceId)}/interfaces`, body),
  applyTemplates: (deviceId: string) => post<{ created: number }>(`/api/v1/devices/${enc(deviceId)}/interfaces/apply-template`),
  updateInterface: (id: string, body: S['UpdateInterfaceRequest']) => patch<Interface>(`/api/v1/interfaces/${enc(id)}`, body),
  deleteInterface: (id: string) => send<void>('DELETE', `/api/v1/interfaces/${enc(id)}`),
  cables: (f: { site_id?: string; device_id?: string; status?: string }, cursor?: string) =>
    getJSON<Page<Cable>>('/api/v1/cables' + q({ limit: '50', cursor, site_id: f.site_id, device_id: f.device_id, status: f.status })),
  createCable: (body: S['CreateCableRequest']) => post<Cable>('/api/v1/cables', body),
  updateCable: (id: string, body: S['UpdateCableRequest']) => patch<Cable>(`/api/v1/cables/${enc(id)}`, body),
  deleteCable: (id: string) => send<void>('DELETE', `/api/v1/cables/${enc(id)}`),

  vrfs: () => getJSON<Page<Vrf>>('/api/v1/ipam/vrfs'),
  createVrf: (body: S['CreateVrfRequest']) => post<Vrf>('/api/v1/ipam/vrfs', body),
  updateVrf: (id: string, body: S['UpdateVrfRequest']) => patch<Vrf>(`/api/v1/ipam/vrfs/${enc(id)}`, body),
  deleteVrf: (id: string) => send<void>('DELETE', `/api/v1/ipam/vrfs/${enc(id)}`),

  prefixes: (f: PrefixFilters, cursor?: string) => getJSON<Page<Prefix>>('/api/v1/ipam/prefixes' + q({
    limit: '200', cursor, vrf_id: f.vrf_id, site_id: f.site_id, family: f.family, status: f.status, contains: f.contains, q: f.q
  })),
  createPrefix: (body: S['CreatePrefixRequest']) => post<Prefix>('/api/v1/ipam/prefixes', body),
  updatePrefix: (id: string, body: S['UpdatePrefixRequest']) => patch<Prefix>(`/api/v1/ipam/prefixes/${enc(id)}`, body),
  deletePrefix: (id: string) => send<void>('DELETE', `/api/v1/ipam/prefixes/${enc(id)}`),
  utilization: (id: string) => getJSON<PrefixUtilization>(`/api/v1/ipam/prefixes/${enc(id)}/utilization`),
  availableAddresses: (id: string, f: { q?: string }, cursor?: string) => getJSON<S['AvailableAddressPage']>(`/api/v1/ipam/prefixes/${enc(id)}/available` + q({ limit: '50', ...f, cursor })),

  addresses: (f: AddressFilters, cursor?: string) => getJSON<Page<IpAddress>>('/api/v1/ipam/addresses' + q({
    limit: '50', cursor, vrf_id: f.vrf_id, prefix_id: f.prefix_id, site_id: f.site_id, device_id: f.device_id, status: f.status, q: f.q,
    unassigned: f.unassigned ? 'true' : undefined
  })),
  createAddress: (body: S['CreateAddressRequest']) => post<IpAddress>('/api/v1/ipam/addresses', body),
  updateAddress: (id: string, body: S['UpdateAddressRequest']) => patch<IpAddress>(`/api/v1/ipam/addresses/${enc(id)}`, body),
  deleteAddress: (id: string) => send<void>('DELETE', `/api/v1/ipam/addresses/${enc(id)}`),

  vlans: (cursor?: string) => getJSON<Page<Vlan>>('/api/v1/ipam/vlans' + q({ limit: '50', cursor })),
  allVlans: (cursor?: string) => getJSON<Page<Vlan>>('/api/v1/ipam/vlans' + q({ limit: '200', cursor })),
  createVlan: (body: S['CreateVlanRequest']) => post<Vlan>('/api/v1/ipam/vlans', body),
  updateVlan: (id: string, body: S['UpdateVlanRequest']) => patch<Vlan>(`/api/v1/ipam/vlans/${enc(id)}`, body),
  deleteVlan: (id: string) => send<void>('DELETE', `/api/v1/ipam/vlans/${enc(id)}`),
  setInterfaceVlans: (id: string, vlans: { vlan_id: string; mode: 'tagged' | 'untagged' }[]) =>
    send<{ vlans: InterfaceVlan[] }>('PUT', `/api/v1/interfaces/${enc(id)}/vlans`, { body: { vlans } }),

  /** The CSV text is read in the browser and sent once; it is never kept. */
  stageImport: (csv: string) => send<InventoryImport>('POST', '/api/v1/imports/inventory', { rawText: csv }),
  commitImport: (id: string, body: S['CommitImportRequest']) => post<InventoryImport>(`/api/v1/imports/${enc(id)}/commit`, body),

  managementCidrs: (siteId?: string) => getJSON<{ items: ManagementCidr[] }>('/api/v1/bmc/management-cidrs' + q({ site_id: siteId })),
  createManagementCidr: (body: S['CreateManagementCidrRequest']) => post<ManagementCidr>('/api/v1/bmc/management-cidrs', body),
  deleteManagementCidr: (id: string) => send<void>('DELETE', `/api/v1/bmc/management-cidrs/${enc(id)}`),
  bmcEndpoints: (f: { site_id?: string; connectivity?: string; q?: string; limit?: string; page?: string }) => getJSON<S['BmcEndpointPage']>('/api/v1/bmc/endpoints' + q(f)),
  /** The device's BMC endpoint, or null when none is configured yet. */
  deviceBmc: async (deviceId: string) => {
    try { return await getJSON<BmcEndpoint>(`/api/v1/devices/${enc(deviceId)}/bmc`) } catch (e) {
      if (e instanceof ApiError && e.code === 'bmc_not_configured') return null
      throw e
    }
  },
  createDeviceBmc: (deviceId: string, body: S['CreateBmcEndpointRequest']) => post<BmcEndpoint>(`/api/v1/devices/${enc(deviceId)}/bmc`, body),
  updateBmcEndpoint: (id: string, body: S['UpdateBmcEndpointRequest']) => patch<BmcEndpoint>(`/api/v1/bmc/endpoints/${enc(id)}`, body),
  replaceBmcCredential: (id: string, body: S['ReplaceBmcCredentialRequest']) => send<BmcEndpoint>('PUT', `/api/v1/bmc/endpoints/${enc(id)}/credential`, { body }),
  testBmcEndpoint: (id: string) => post<BmcJob>(`/api/v1/bmc/endpoints/${enc(id)}/test`),
  reviewBmcEndpoint: (id: string, body: S['ReviewBmcEndpointRequest']) => post<BmcEndpoint>(`/api/v1/bmc/endpoints/${enc(id)}/review`, body),
  setBmcMonitoring: (id: string, body: S['SetBmcMonitoringRequest']) => send<BmcEndpoint>('PUT', `/api/v1/bmc/endpoints/${enc(id)}/monitoring`, { body }),
  archiveBmcEndpoint: (id: string, rowVersion: number) => send<void>('DELETE', `/api/v1/bmc/endpoints/${enc(id)}` + q({ row_version: String(rowVersion) })),
  bmcJob: (id: string) => getJSON<BmcJob>(`/api/v1/bmc/jobs/${enc(id)}`),
  vaultStatus: () => getJSON<VaultStatus>('/api/v1/bmc/vault'),
  vaultCredentials: (f: { site_id?: string; status?: string; q?: string; limit?: string; page?: string }, cursor?: string) => getJSON<S['VaultCredentialPage']>('/api/v1/bmc/credentials' + q({ limit: '100', ...f, cursor })),
  vaultCredential: (id: string) => getJSON<VaultCredential>(`/api/v1/bmc/credentials/${enc(id)}`),
  createVaultCredential: (body: S['CreateVaultCredentialRequest']) => post<VaultCredential>('/api/v1/bmc/credentials', body),
  renameVaultCredential: (id: string, body: S['RenameVaultCredentialRequest']) => patch<VaultCredential>(`/api/v1/bmc/credentials/${enc(id)}`, body),
  replaceVaultCredential: (id: string, body: S['ReplaceVaultCredentialRequest']) => send<VaultCredential>('PUT', `/api/v1/bmc/credentials/${enc(id)}/secret`, { body }),
  retireVaultCredential: (id: string, body: S['RetireVaultCredentialRequest']) => post<VaultCredential>(`/api/v1/bmc/credentials/${enc(id)}/retire`, body),
  vaultCredentialAccess: (id: string, cursor?: string) => getJSON<S['VaultAccessPage']>(`/api/v1/bmc/credentials/${enc(id)}/access` + q({ limit: '50', cursor })),
  createBmcImport: (form: FormData) => send<BmcImportBatch>('POST', '/api/v1/bmc/imports', { form }),
  bmcImport: (id: string) => getJSON<BmcImportBatch>(`/api/v1/bmc/imports/${enc(id)}`),
  commitBmcImport: (id: string) => post<BmcImportBatch>(`/api/v1/bmc/imports/${enc(id)}/commit`),
  cancelBmcImport: (id: string) => send<void>('DELETE', `/api/v1/bmc/imports/${enc(id)}`),

  deviceMonitoring: (deviceId: string) => getJSON<DeviceMonitoring>(`/api/v1/devices/${enc(deviceId)}/monitoring`),
  syncDeviceMonitoring: (deviceId: string) => post<S['SyncAccepted']>(`/api/v1/devices/${enc(deviceId)}/monitoring/sync`),
  deviceComponents: (deviceId: string) => getJSON<ComponentGroups>(`/api/v1/devices/${enc(deviceId)}/components`),
  componentChanges: (deviceId: string, cursor?: string) => getJSON<Page<ComponentChange>>(`/api/v1/devices/${enc(deviceId)}/component-changes` + q({ limit: '20', cursor })),
  deviceEvents: (deviceId: string, cursor?: string) => getJSON<Page<HardwareEvent>>(`/api/v1/devices/${enc(deviceId)}/events` + q({ limit: '20', cursor })),
  powerTransitions: (deviceId: string, cursor?: string) => getJSON<Page<PowerTransition>>(`/api/v1/devices/${enc(deviceId)}/power-transitions` + q({ limit: '20', cursor })),
  monitoringHealth: (f: { site_id?: string }, cursor?: string) => getJSON<Page<HealthRow>>('/api/v1/monitoring/health' + q({ limit: '100', ...f, cursor })),
  monitoringEvents: (f: { site_id?: string; severity?: string; limit?: string }, cursor?: string) => getJSON<Page<HardwareEvent>>('/api/v1/monitoring/events' + q({ limit: '50', ...f, cursor })),
  /** One numbered page of the event log, with totals. */
  searchEvents: (f: Record<string, string | undefined>) => getJSON<S['HardwareEventPage']>('/api/v1/monitoring/events' + q(f)),
  systemStatus: () => getJSON<SystemStatus>('/api/v1/system/status'),
  testNotification: (channel: TestNotification['channel']) => send<TestNotification>('POST', '/api/v1/system/notifications/test', { body: { channel } }),
  getTestNotification: (id: string) => getJSON<TestNotification>(`/api/v1/system/notifications/test/${id}`),
  collectorStatus: () => getJSON<CollectorStatus>('/api/v1/monitoring/collector'),
  alerts: (f: { status?: string; severity?: string; site_id?: string; limit?: string }, cursor?: string) => getJSON<Page<Alert>>('/api/v1/alerts' + q({ limit: '50', ...f, cursor })),
  alert: (id: string) => getJSON<AlertDetail>(`/api/v1/alerts/${enc(id)}`),
  ackAlert: (id: string) => post<AlertDetail>(`/api/v1/alerts/${enc(id)}/ack`, {}),
  resolveAlert: (id: string, reason: string) => post<AlertDetail>(`/api/v1/alerts/${enc(id)}/resolve`, { reason }),
  maintenanceWindows: (f: { include_past?: boolean }, cursor?: string) => getJSON<Page<MaintenanceWindow>>('/api/v1/maintenance-windows' + q({ limit: '50', cursor, include_past: f.include_past ? 'true' : undefined })),
  createMaintenanceWindow: (body: S['MaintenanceWindowCreate']) => post<MaintenanceWindow>('/api/v1/maintenance-windows', body),
  endMaintenanceWindow: (id: string) => post<void>(`/api/v1/maintenance-windows/${enc(id)}/end`),
  deviceMetrics: (deviceId: string, f: { key?: string; scope?: string; range?: string }) => getJSON<MetricSeries>(`/api/v1/devices/${enc(deviceId)}/metrics` + q(f)),
  monitoringPower: (f: { site_id?: string; rack_id?: string }) => getJSON<PowerSummary>('/api/v1/monitoring/power' + q(f)),
  powerHistory: (f: { range: string; site_id?: string; rack_id?: string }) => getJSON<PowerHistory>('/api/v1/monitoring/power/history' + q(f)),
  currentHistory: (f: { range: string; site_id?: string; rack_id?: string }) => getJSON<CurrentHistory>('/api/v1/monitoring/current/history' + q(f)),
  energyReport: (f: EnergyFilters) => getJSON<EnergyReport>('/api/v1/reports/energy' + q({ ...f })),
  energyReportFile: (f: EnergyFilters) => '/api/v1/reports/energy' + q({ ...f, format: 'xlsx' }),
  currentReport: (f: CurrentFilters) => getJSON<CurrentReport>('/api/v1/reports/current' + q({ ...f })),
  currentReportFile: (f: CurrentFilters & { value: 'highest' | 'average' }) => '/api/v1/reports/current' + q({ ...f, format: 'xlsx' }),
  overview: (f: { site_id?: string } = {}) => getJSON<Overview>('/api/v1/overview' + q(f))
}

export interface CurrentFilters { group: CurrentReport['group']; period: CurrentReport['period']; from?: string; to?: string; site_id?: string; rack_id?: string }
export interface EnergyFilters { group: EnergyReport['group']; period: EnergyReport['period']; from?: string; to?: string; site_id?: string; rack_id?: string }

export interface DeviceFilters {
  site_id?: string
  category?: string
  lifecycle?: string
  q?: string
  unplaced?: boolean
  include_archived?: boolean
}

export interface PrefixFilters { vrf_id?: string; site_id?: string; family?: string; status?: string; contains?: string; q?: string }
export interface AddressFilters { vrf_id?: string; prefix_id?: string; site_id?: string; device_id?: string; status?: string; unassigned?: boolean; q?: string }
