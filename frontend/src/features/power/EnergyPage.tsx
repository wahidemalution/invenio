import { EnergyUsage } from './EnergyUsage'

/** Monitoring → Energy Reports: the permanent usage records (ADR-0010). */
export function EnergyPage() {
  return <>
    <div className="page-header">
      <div><h1>Energy Reports</h1><p><span>Server energy usage records by rack, site, or server. Daily records are retained permanently.</span></p></div>
    </div>
    <EnergyUsage />
  </>
}
