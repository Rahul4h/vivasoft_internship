import { useEffect, useRef, useState } from 'react'
import './App.css'

type Order = { id: string; productId: string; quantity: number; total: number; createdAt: string }
const API = import.meta.env.VITE_API_URL ?? 'http://localhost:5080'
const pendingKey = 'vivaorder.pending-order'
const completedKey = 'vivaorder.completed-order'
const readPending = () => { try { return JSON.parse(localStorage.getItem(pendingKey) ?? 'null') as { key: string; quantity: number } | null } catch { return null } }
const readCompleted = () => { try { return JSON.parse(localStorage.getItem(completedKey) ?? 'null') as Order | null } catch { return null } }

function App() {
  const [quantity, setQuantity] = useState(() => readPending()?.quantity ?? 1)
  const [hasPending, setHasPending] = useState(() => Boolean(readPending()))
  const [busy, setBusy] = useState(false)
  const [order, setOrder] = useState<Order | null>(() => readCompleted())
  const [error, setError] = useState('')
  const lock = useRef(false)

  async function submit() {
    if (lock.current) return
    lock.current = true
    setBusy(true); setError('')
    try {
      // Serialize checkout startup across tabs. A waiting tab re-reads shared state
      // after the lock, so it cannot mint a second key for the same active checkout.
      const checkout = async () => {
        const completed = readCompleted()
        if (completed) { setOrder(completed); return }
        const pending = readPending()
        const orderQuantity = pending?.quantity ?? quantity
        const key = pending?.key ?? crypto.randomUUID()
        if (!pending) localStorage.setItem(pendingKey, JSON.stringify({ key, quantity: orderQuantity }))
        setHasPending(true)
        const response = await fetch(`${API}/api/orders`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
          body: JSON.stringify({ productId: 'shoe-001', quantity: orderQuantity }),
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data.error ?? 'Order request failed. Retry with the same key.')
        localStorage.setItem(completedKey, JSON.stringify(data))
        localStorage.removeItem(pendingKey)
        setOrder(data); setHasPending(false)
      }
      if (navigator.locks) await navigator.locks.request('vivaorder.checkout', checkout)
      else await checkout()
    } catch (e) { setError(e instanceof Error ? e.message : 'Network error. Retry safely.') }
    finally { lock.current = false; setBusy(false) }
  }

  function startAnotherOrder() {
    localStorage.removeItem(completedKey)
    localStorage.removeItem(pendingKey)
    setOrder(null); setHasPending(false); setError('')
  }

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === completedKey) setOrder(readCompleted())
      if (event.key === pendingKey) setHasPending(Boolean(readPending()))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  return <main className="page">
    <nav><span className="brand">SOLE / CO.</span><span className="nav-note">SECURE CHECKOUT</span></nav>
    <section className="layout">
      <div className="visual"><div className="badge">LIMITED RELEASE · 2026</div><div className="shoe">👟</div><div className="visual-caption">MOVE WITH<br/><i>INTENTION.</i></div><span className="serial">SC—001 / EVERYDAY RUNNER</span></div>
      <div className="panel"><p className="eyebrow">THE EVERYDAY COLLECTION</p><h1>One good<br/>step at a time.</h1><p className="desc">Built for the miles between big moments. Light, comfortable, made to move.</p>
        <div className="product"><div><b>Everyday Runner</b><small>Cloud mesh · Chalk / Moss</small></div><strong>$79.99</strong></div>
        <label htmlFor="quantity">QUANTITY</label><div className="qty"><button disabled={busy || hasPending || quantity <= 1} onClick={() => setQuantity(q => q - 1)} aria-label="Decrease quantity">−</button><span>{quantity.toString().padStart(2,'0')}</span><button disabled={busy || hasPending || quantity >= 20} onClick={() => setQuantity(q => q + 1)} aria-label="Increase quantity">+</button></div>
        <button className="buy" onClick={order ? startAnotherOrder : submit} disabled={busy}>{busy ? <><span className="spinner"/> PLACING ORDER…</> : order ? <>ORDER AGAIN <span>↗</span></> : <>PLACE ORDER <span>↗</span></>}</button>
        <div className="trust"><span>◇</span> Secure checkout <span>·</span> Free shipping <span>·</span> 30-day returns</div>
        {error && <p className="message error" role="alert">{error} Your request is safe to retry.</p>}
        {order && <div className="message success" role="status"><b>Order confirmed</b><span>#{order.id.slice(0,8).toUpperCase()} · {order.quantity} pair{order.quantity > 1 ? 's' : ''} · ${order.total.toFixed(2)}</span></div>}
        <p className="footnote">One click, one order. If your connection drops, retry safely.</p>
      </div>
    </section><footer><span>SOLE / CO. © 2026</span><span>THOUGHTFULLY MADE. READY FOR ANYWHERE.</span></footer>
  </main>
}
export default App
