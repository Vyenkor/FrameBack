import { describe, expect, it } from 'vitest'
import { exportConfig, importConfig, library, resetLibraryForTest, saveMessagePreset, saveMonitorTemplate, saveSessionPreset } from '../src/library'

const monitorRows = [{
  enabled: true, name: '温度', target: '1', fn: '3' as const, addr: '0', type: 'Float' as const,
  order: 'BE' as const, scale: '0.1', unit: '℃'
}]

describe('library', () => {
  it('saves and exports presets', () => {
    resetLibraryForTest()
    saveSessionPreset({ name: '锅炉房', mode: 'TCP', params: { ip: '192.168.1.20', port: '502', serial: '', speed: '9600', bits: '8', parity: '无', stop: '1' } })
    saveMessagePreset('读温度', '00 01 00 00 00 06 01 03 00 00 00 01')
    saveMonitorTemplate('温度表', '1000', monitorRows)
    expect(library.sessions[0].name).toBe('锅炉房')
    expect(library.messages[0].hex).toContain('00 01')
    expect(library.monitors[0].rows[0].type).toBe('Float')
    const exported = JSON.parse(exportConfig())
    expect(exported.version).toBe(1)
    expect(exported.monitors).toHaveLength(1)
  })

  it('replaces same-name items on import', () => {
    resetLibraryForTest()
    saveMessagePreset('读温度', '00 01 00 00 00 06 01 03 00 00 00 01')
    importConfig(JSON.stringify({
      version: 1, sessions: [], monitors: [],
      messages: [{ id: 'other', name: '读温度', hex: '01 03 00 00 00 01 84 0A' }]
    }))
    expect(library.messages).toHaveLength(1)
    expect(library.messages[0].hex).toBe('01 03 00 00 00 01 84 0A')
  })

  it('rejects invalid or unsupported configuration', () => {
    expect(() => importConfig('{')).toThrow('有效 JSON')
    expect(() => importConfig(JSON.stringify({ version: 2 }))).toThrow('版本')
    expect(() => saveMessagePreset('坏报文', '01 02 0')).toThrow('完整字节')
    expect(() => saveMonitorTemplate('太快', '100', monitorRows)).toThrow('200 至 60000')
    expect(() => saveMonitorTemplate('坏行', '1000', [{ ...monitorRows[0], addr: 'abc' }])).toThrow('地址范围')
    expect(() => saveMonitorTemplate('越界', '1000', [{ ...monitorRows[0], addr: '65536' }])).toThrow('地址范围')
    expect(() => saveMonitorTemplate('类型不匹配', '1000', [{ ...monitorRows[0], fn: '1' }])).toThrow('数据类型不适用于当前功能码')
    saveMessagePreset('连续字节', '010300000001840a')
    expect(library.messages.at(-1)?.hex).toBe('01 03 00 00 00 01 84 0A')
  })
})
