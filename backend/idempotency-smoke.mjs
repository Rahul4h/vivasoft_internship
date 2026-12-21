import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const api = process.env.API_URL ?? 'http://localhost:5080'
const key = randomUUID()
const payload = JSON.stringify({ productId: 'shoe-001', quantity: 2 })

async function post(idempotencyKey, body = payload) {
  const response = await fetch(`${api}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body,
  })
  return { status: response.status, body: await response.json() }
}

const results = await Promise.all(Array.from({ length: 50 }, () => post(key)))
if (results.some(result => result.status !== 200)) throw new Error('A same-key request did not succeed.')
const ids = new Set(results.map(result => result.body.id))
if (ids.size !== 1) throw new Error(`Expected one order ID, received ${ids.size}.`)

const countSql = `SELECT COUNT(*) FROM "Orders" o JOIN "Idempotency" i ON i."OrderId" = o."Id" WHERE i."Key" = '${key}';`
const count = Number(execFileSync('docker', ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'viva', '-d', 'vivaorders', '-tAc', countSql], { encoding: 'utf8' }).trim())
if (count !== 1) throw new Error(`Expected one persisted order for the key, found ${count}.`)

const mismatch = await post(key, JSON.stringify({ productId: 'shoe-001', quantity: 3 }))
if (mismatch.status !== 409) throw new Error(`Expected payload mismatch to return 409, received ${mismatch.status}.`)

const separate = await post(randomUUID())
if (separate.status !== 200 || separate.body.id === results[0].body.id) throw new Error('A distinct key should create a distinct valid order.')
console.log(`PASS: 50 concurrent retries returned order ${results[0].body.id}; DB count=${count}; payload mismatch=409; distinct key created a new order.`)
