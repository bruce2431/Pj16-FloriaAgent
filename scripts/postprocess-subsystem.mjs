#!/usr/bin/env bun
// Patch PE OptionalHeader.Subsystem to Windows GUI (2) so double-click opens no console.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const exe = resolve(process.argv[2])
const desired = Number(process.argv[3] ?? 2)
const buf = readFileSync(exe)
const pe = buf.readUInt32LE(0x3c)
if (buf.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('not a PE file: ' + exe)
const opt = pe + 24
const magic = buf.readUInt16LE(opt)
if (magic !== 0x10b && magic !== 0x20b) throw new Error('unknown optional header magic: ' + magic)
const current = buf.readUInt16LE(opt + 68)
if (current !== desired) {
  buf.writeUInt16LE(desired, opt + 68)
  writeFileSync(exe, buf)
}
console.log(`[subsystem] ${exe} ${current} -> ${desired}`)
