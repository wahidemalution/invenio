import { createBrowserRouter, Navigate, Outlet, type RouteObject } from 'react-router'
import { AppShell } from './AppShell'
import { navItems } from './navigation'
import { OverviewPage } from '@/features/overview/OverviewPage'
import { NotFoundPage, PlannedPage } from '@/features/planned/PlannedPage'
import { ForcedPasswordPage, LoginPage } from '@/features/auth/LoginPage'
import { can, RequireSession, useSession } from '@/features/auth/session'
import { AccountPage } from '@/features/account/AccountPage'
import { UserDetailPage, UsersPage } from '@/features/users/UsersPage'
import { AuditPage } from '@/features/audit/AuditPage'
import { SitesPage } from '@/features/inventory/SitesPage'
import { RacksPage } from '@/features/inventory/RacksPage'
import { RackDetailPage } from '@/features/inventory/RackDetailPage'
import { DevicesPage } from '@/features/inventory/DevicesPage'
import { PartTypesPage, VendorsPage } from '@/features/parts/CatalogPages'
import { PartsPage } from '@/features/parts/PartsPage'
import { DeviceDetailPage } from '@/features/inventory/DeviceDetailPage'
import { ConnectionsPage } from '@/features/inventory/ConnectionsPage'
import { PrefixesPage } from '@/features/inventory/PrefixesPage'
import { AddressesPage } from '@/features/inventory/AddressesPage'
import { VlansPage } from '@/features/inventory/VlansPage'
import { DeviceTypesPage } from '@/features/inventory/DeviceTypesPage'
import { BmcConnectionsPage } from '@/features/bmc/BmcConnectionsPage'
import { BmcImportPage } from '@/features/bmc/BmcImportPage'
import { VaultPage } from '@/features/vault/VaultPage'
import { CredentialPage } from '@/features/vault/CredentialPage'
import { HealthPage } from '@/features/monitoring/HealthPage'
import { EventsPage } from '@/features/monitoring/EventsPage'
import { AlertsPage } from '@/features/alerts/AlertsPage'
import { MaintenancePage } from '@/features/maintenance/MaintenancePage'
import { SystemPage } from '@/features/system/SystemPage'
import { OldEnergyAddress, PowerEnergyPage } from '@/features/power/PowerEnergyPage'

export const built = new Set([
  '/overview', '/settings/account', '/settings/users', '/settings/audit', '/settings/collectors', '/settings/vault',
  '/infrastructure/sites', '/infrastructure/racks', '/infrastructure/devices', '/infrastructure/parts', '/infrastructure/device-types', '/infrastructure/part-types', '/infrastructure/vendors', '/infrastructure/connections',
  '/ipam/prefixes', '/ipam/addresses', '/ipam/vlans', '/monitoring/health', '/monitoring/events',
  '/monitoring/alerts', '/monitoring/power', '/operations/maintenance', '/settings/system'
])

/** Friendly 403 view; the API enforces the same permission. */
function RequirePermission({ anyOf }: { anyOf: string[] }) {
  const { data: me } = useSession()
  if (anyOf.some(p => can(me, p))) return <Outlet />
  return <div className="page-header"><div>
    <h1>Access denied</h1>
    <p><span>Your account does not have the required role for this page. Ask a security administrator to grant the appropriate role.</span></p>
  </div></div>
}

export const routes: RouteObject[] = [
  { path: 'login', element: <LoginPage /> },
  { path: 'ganti-password', element: <ForcedPasswordPage /> },
  {
    element: <RequireSession />,
    children: [{
      element: <AppShell />,
      children: [
        { index: true, element: <Navigate to="/overview" replace /> },
        { path: 'overview', element: <OverviewPage /> },
        { path: 'settings/account', element: <AccountPage /> },
        { element: <RequirePermission anyOf={['users.manage']} />, children: [
          { path: 'settings/users', element: <UsersPage /> },
          { path: 'settings/users/:userId', element: <UserDetailPage /> }
        ] },
        { element: <RequirePermission anyOf={['audit.read', 'audit.read_site']} />, children: [
          { path: 'settings/audit', element: <AuditPage /> }
        ] },
        { element: <RequirePermission anyOf={['system.read']} />, children: [
          { path: 'settings/system', element: <SystemPage /> }
        ] },
        { element: <RequirePermission anyOf={['monitoring.read']} />, children: [
          { path: 'monitoring/health', element: <HealthPage /> },
          { path: 'monitoring/events', element: <EventsPage /> },
          { path: 'monitoring/alerts', element: <AlertsPage /> },
          { path: 'monitoring/power', element: <PowerEnergyPage /> },
          { path: 'monitoring/energy', element: <OldEnergyAddress /> },
          { path: 'operations/maintenance', element: <MaintenancePage /> }
        ] },
        { element: <RequirePermission anyOf={['inventory.read']} />, children: [
          { path: 'infrastructure/sites', element: <SitesPage /> },
          { path: 'infrastructure/racks', element: <RacksPage /> },
          { path: 'infrastructure/racks/:rackId', element: <RackDetailPage /> },
          { path: 'infrastructure/devices', element: <DevicesPage /> },
          { path: 'infrastructure/parts', element: <PartsPage /> },
          { path: 'infrastructure/part-types', element: <PartTypesPage /> },
          { path: 'infrastructure/vendors', element: <VendorsPage /> },
          { path: 'infrastructure/devices/:deviceId', element: <DeviceDetailPage /> },
          { path: 'infrastructure/device-types', element: <DeviceTypesPage /> },
          { path: 'infrastructure/connections', element: <ConnectionsPage /> },
          { path: 'ipam/prefixes', element: <PrefixesPage /> },
          { path: 'ipam/addresses', element: <AddressesPage /> },
          { path: 'ipam/vlans', element: <VlansPage /> },
          { path: 'settings/collectors', element: <BmcConnectionsPage /> }
        ] },
        { element: <RequirePermission anyOf={['credentials.manage']} />, children: [
          { path: 'settings/vault', element: <VaultPage /> },
          { path: 'settings/vault/:credentialId', element: <CredentialPage /> },
          { path: 'settings/collectors/import', element: <BmcImportPage /> }
        ] },
        ...navItems.filter(item => !built.has(item.to)).map(item => ({ path: item.to.slice(1), element: <PlannedPage /> })),
        { path: '*', element: <NotFoundPage /> }
      ]
    }]
  }
]

export const createRouter = () => createBrowserRouter(routes)
