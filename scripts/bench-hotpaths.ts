import { execFileSync } from 'node:child_process'
import { cpus, totalmem } from 'node:os'
import { bytesToBase64, base64ToBytes, parseWireJson } from '../packages/protocol/src/index.js'
import { decryptFrame, encryptFrame } from '../packages/crypto/src/index.js'
import { foldHistory } from '../packages/app-core/src/state/event-reducer.js'
import { buildWorkspaceTreeParents } from '../packages/app-core/src/lib/workspace-tree.js'

type Stats = { medianMs: number; opsPerSec: number; samplesMs: number[] }
function measure(fn: () => void, iterations: number, samples = 5, warmup = 3): Stats {
  for (let i = 0; i < warmup; i += 1) fn()
  const samplesMs: number[] = []
  for (let sample = 0; sample < samples; sample += 1) {
    const start = performance.now()
    for (let i = 0; i < iterations; i += 1) fn()
    samplesMs.push((performance.now() - start) / iterations)
  }
  const sorted = [...samplesMs].sort((a, b) => a - b)
  const medianMs = sorted[Math.floor(sorted.length / 2)]!
  return { medianMs, opsPerSec: 1000 / medianMs, samplesMs }
}

const base64Bytes = Uint8Array.from({ length: 64 * 1024 }, (_, i) => (i * 31 + 7) & 0xff)
const base64Text = Buffer.from(base64Bytes).toString('base64')
const wirePayload = { v: 1, id: 'bench', type: 'relay', timestamp: 1, payload: { ciphertext: 'a'.repeat(4096), rows: Array.from({ length: 256 }, (_, i) => ({ i, name: `row-${i}`, values: [i, i + 1, i + 2] })) } }
const wireText = JSON.stringify(wirePayload)
const key = new Uint8Array(32).fill(7)
const plaintext = Uint8Array.from({ length: 256 * 1024 }, (_, i) => (i * 13 + 11) & 0xff)
const encrypted = encryptFrame(key, plaintext)
const historyEvents = Array.from({ length: 3000 }, (_, i) => ({ event: { type: 'assistant/chunk', time: i + 1, data: { turn: 1, step: i, chunk: { type: 'text-delta', index: 0, text: 'x' } } } }))
const workspaces = Array.from({ length: 3000 }, (_, i) => {
  const root = i % 20 === 0
  const rootIndex = root ? i : i - (i % 20)
  return { workspaceId: `ws-${i}`, title: `Workspace ${i}`, path: root ? `/repo/root-${i}` : `/repo/root-${rootIndex}/sub-${i}`, sessionIds: [`s-${i}`] }
})

const results: Record<string, Stats & { mbPerSec?: number }> = {}
function add(name: string, fn: () => void, iterations: number, kib?: number): void {
  const stats = measure(fn, iterations)
  results[name] = { ...stats, ...(kib === undefined ? {} : { mbPerSec: (kib * 1000) / stats.medianMs }) }
}
add('protocol/base64-encode-64KiB', () => bytesToBase64(base64Bytes), 100, 64)
add('protocol/base64-decode-64KiB', () => base64ToBytes(base64Text, { canonical: true }), 100, 64)
add('protocol/parseWireJson-32KiB', () => parseWireJson(wireText), 200, 32)
add('crypto/chacha20poly1305-encrypt-256KiB', () => encryptFrame(key, plaintext), 30, 256)
add('crypto/chacha20poly1305-decrypt-256KiB', () => decryptFrame(key, encrypted), 30, 256)
add('app-core/foldHistory-3000-steps', () => foldHistory(historyEvents, 'bench'), 3)
add('app-core/buildWorkspaceTreeParents-3000', () => buildWorkspaceTreeParents(workspaces), 5)

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
process.stdout.write(JSON.stringify({ label: process.env.BENCH_LABEL ?? commit, commit, node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model, memoryBytes: totalmem(), results }, null, 2) + '\n')
