export const nav = [
  ['Workspace', [['Ikhtisar', '/overview', 'layout-dashboard']]],
  ['Infrastruktur', [
    ['Site & Ruangan', '/infrastructure/sites', 'building-2'],
    ['Rack', '/infrastructure/racks', 'panels-top-left'],
    ['Perangkat', '/infrastructure/devices', 'server'],
    ['Tipe Perangkat', '/infrastructure/device-types', 'box'],
    ['Koneksi', '/infrastructure/connections', 'cable']]],
  ['IPAM', [
    ['Prefix IP', '/ipam/prefixes', 'network'],
    ['Alamat IP', '/ipam/addresses', 'waypoints'],
    ['VLAN & VRF', '/ipam/vlans', 'layers-3']]],
  ['Monitoring', [
    ['Kesehatan', '/monitoring/health', 'heart-pulse'],
    ['Daya & Termal', '/monitoring/power', 'zap'],
    ['Alert', '/monitoring/alerts', 'bell'],
    ['Event Log', '/monitoring/events', 'scroll-text']]],
  ['Operasi', [
    ['Aksi Daya', '/operations/power-actions', 'power'],
    ['Pemeliharaan', '/operations/maintenance', 'wrench']]],
  ['Pengaturan', [['Pengaturan', '/settings/collectors', 'settings']]]
];
export const pages = nav.flatMap(([, entries]) => entries);
export const sites = [
  { id:'jkt', code:'JKT-01', name:'Jakarta', devices:132, health:[119,7,3,3], servers:94, fresh:86, power:14.21, racks:8, used:246 },
  { id:'sby', code:'SBY-01', name:'Surabaya', devices:74, health:[65,5,1,3], servers:54, fresh:49, power:6.48, racks:5, used:152 },
  { id:'btm', code:'BTM-01', name:'Batam', devices:42, health:[38,2,1,1], servers:32, fresh:31, power:4.11, racks:3, used:93 }
];
export const rackSamples = [
  ['JKT-R01','jkt','Ruang A',39], ['JKT-R03','jkt','Ruang A',34], ['SBY-R02','sby','Ruang B',31],
  ['JKT-R02','jkt','Ruang A',32], ['SBY-R01','sby','Ruang B',33], ['BTM-R01','btm','Ruang A',34],
  ['SBY-R03','sby','Ruang B',29], ['BTM-R02','btm','Ruang A',29], ['BTM-R03','btm','Ruang A',30]
];
export const alerts = [
  ['a1','Kritis','PSU 2 kehilangan redundansi','jkt-srv-012','jkt','09.38','Terbuka','PowerSupply / PSU 2'],
  ['a2','Kritis','BMC tidak terjangkau','sby-srv-007','sby','09.31','Terbuka','Koneksi BMC'],
  ['a3','Peringatan','Suhu inlet melewati 32 °C','jkt-srv-021','jkt','09.24','Diakui','Thermal / Inlet'],
  ['a4','Peringatan','Snapshot perangkat kedaluwarsa','btm-srv-003','btm','09.12','Terbuka','Polling Redfish'],
  ['a5','Kritis','Kesalahan memori terdeteksi','jkt-srv-029','jkt','09.08','Diakui','Memory / DIMM A2'],
  ['a6','Kritis','RAID dalam kondisi degraded','btm-srv-016','btm','08.56','Terbuka','Storage / RAID 1'],
  ['a7','Peringatan','Inventaris komponen berubah','sby-srv-018','sby','08.46','Diakui','Storage / Disk 2'],
  ['a8','Peringatan','Pembacaan daya kedaluwarsa','jkt-srv-004','jkt','08.38','Diakui','Power / Chassis'],
  ['a9','Peringatan','Kipas di luar ambang','sby-srv-031','sby','08.34','Terbuka','Thermal / Fan 4'],
  ['a10','Peringatan','Snapshot perangkat kedaluwarsa','jkt-srv-057','jkt','08.29','Terbuka','Polling Redfish'],
  ['a11','Peringatan','Pembacaan daya kedaluwarsa','btm-srv-020','btm','08.18','Diakui','Power / Chassis'],
  ['a12','Peringatan','Perubahan kecepatan link','jkt-srv-043','jkt','08.07','Terbuka','Network / NIC 1']
];
export const activity = [
  ['bell','orange','Alert diakui','Suhu inlet · jkt-srv-021','09.39','jkt'],
  ['server','purple','Perangkat ditambahkan','jkt-srv-053 · JKT-R03','09.17','jkt'],
  ['power','green','Restart terverifikasi','sby-srv-009 · OP-2041','08.54','sby'],
  ['wrench','gray','Pemeliharaan dijadwalkan','BTM-01 · CHG-0042','08.32','btm']
];
export const healthInfo = [
  ['Sehat','#16a881'], ['Peringatan','#e8a23a'], ['Kritis','#e46683'], ['Tidak diketahui','#9da7c1']
];
export const rangedSeries = {
  '1j': [20.7,21.9,21.3,21.7,22,21.4,22.5,23,22.8,22.2,22.6,24,24.5,24.1,24.8,24.4,25,24.8],
  '6j': [16.7,18.1,18.4,17.9,19.1,20.5,19.6,18.7,19.2,19.5,21.4,22,20.9,20.1,21.3,21.6,22.8,24.4,23.7,24.8],
  '24j': [16.2,16.1,17.4,17.7,16.9,17.7,16.1,16.6,17.8,18.7,19.8,18.9,21.3,21.6,20.8,22.2,23.8,22.7,23.9,22.4,23.5,null,22.3,22.9,24.9,24.4,25.5,24.8],
  '7h': [19.1,20.9,19.2,20.7,23.3,25,23.4,null,21.1,19.6,22,21.3,23.4,25.1,24.8],
  '30h': [15.9,17.7,16.4,19.1,18,19.4,21,19.2,20.2,22.6,null,25.2,23.4,24.1,25.8,24.8]
};

export const number = (value, digits = 0) => value.toLocaleString("id-ID", { minimumFractionDigits: digits, maximumFractionDigits: digits });
