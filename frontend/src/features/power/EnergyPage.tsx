import { EnergyUsage } from './EnergyUsage'

/** Monitoring → Laporan Energi: the permanent usage records (ADR-0010). */
export function EnergyPage() {
  return <>
    <div className="page-header">
      <div><h1>Laporan Energi</h1><p><span>Catatan pemakaian listrik server per rack, site, atau server. Catatan harian disimpan permanen.</span></p></div>
    </div>
    <EnergyUsage />
  </>
}
