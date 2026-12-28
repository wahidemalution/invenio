import { HardDrive, Network, Plug, Server, type LucideIcon } from 'lucide-react'

/** Icon per device category; other categories use Box. */
export const categoryIcon: Record<string, LucideIcon> = { server: Server, switch: Network, storage: HardDrive, pdu: Plug }
