import { api } from './api'
import type { SystemStats, ServiceInfo } from '@/types'

/** Réglages › Serveur: the screen plugged into the server (server: services/serverScreen.ts) */
export interface ServerScreen { installed: boolean; on: boolean; at: string | null; error: string | null }

export const systemService = {
  async screen(): Promise<ServerScreen> {
    return (await api.get<{ data: ServerScreen }>('/system/screen')).data.data
  },

  async setScreen(on: boolean): Promise<ServerScreen> {
    return (await api.put<{ data: ServerScreen }>('/system/screen', { on })).data.data
  },

  async getStats(): Promise<SystemStats> {
    const { data } = await api.get<{ success: boolean; data: SystemStats }>('/system/stats')
    return data.data
  },

  async getLogs(lines = 100): Promise<string[]> {
    const { data } = await api.get<{ success: boolean; data: string[] }>(
      `/system/logs?lines=${lines}`,
    )
    return data.data
  },
}

export const servicesService = {
  async getAll(): Promise<ServiceInfo[]> {
    const { data } = await api.get<{ success: boolean; data: ServiceInfo[] }>('/services')
    return data.data
  },

  async toggle(name: string, action: 'start' | 'stop' | 'restart'): Promise<void> {
    await api.post(`/services/${name}/toggle`, { action })
  },

  async getLogs(name: string, lines = 50): Promise<string[]> {
    const { data } = await api.get<{ success: boolean; data: string[] }>(
      `/services/${name}/logs?lines=${lines}`,
    )
    return data.data
  },
}
