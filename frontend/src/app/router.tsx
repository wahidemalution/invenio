import { createBrowserRouter, Navigate, type RouteObject } from 'react-router'
import { AppShell } from './AppShell'
import { navItems } from './navigation'
import { OverviewPage } from '@/features/overview/OverviewPage'
import { NotFoundPage, PlannedPage } from '@/features/planned/PlannedPage'

export const routes: RouteObject[] = [{
  element: <AppShell />,
  children: [
    { index: true, element: <Navigate to="/overview" replace /> },
    { path: 'overview', element: <OverviewPage /> },
    ...navItems.filter(item => item.to !== '/overview').map(item => ({ path: item.to.slice(1), element: <PlannedPage /> })),
    { path: '*', element: <NotFoundPage /> }
  ]
}]

export const createRouter = () => createBrowserRouter(routes)
