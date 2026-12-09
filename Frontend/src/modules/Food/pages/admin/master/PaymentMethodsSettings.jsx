import { useState, useEffect, useCallback } from "react"
import { platformSettingsAPI } from "@food/api"
import { toast } from "sonner"
import { Loader2, Banknote, Wallet, CreditCard } from "lucide-react"

/**
 * Payment methods: which ways of paying the customer app offers for Food and Quick Commerce orders. The app shows only the methods
 * that are on, and the server refuses an order that uses one that is off. Unset = all on. Taxi sets its payment methods per fare.
 * Server side: core/orders/paymentMethods.js (setting key orders.paymentMethods, set at the module level).
 */
const KEY = "orders.paymentMethods"
const MODULES = [
  { key: "food", label: "Food" },
  { key: "quickCommerce", label: "Quick Commerce" },
]
const METHODS = [
  { key: "cash", title: "Cash on delivery", Icon: Banknote, text: "The customer pays the rider in cash." },
  { key: "wallet", title: "Wallet", Icon: Wallet, text: "Paid from the customer's Aodo wallet balance." },
  { key: "razorpay", title: "Online (UPI / card)", Icon: CreditCard, text: "Paid through Razorpay before the order is sent." },
]
const ALL_ON = { cash: true, wallet: true, razorpay: true }

function ModuleCard({ module, initial, onSaved }) {
  const [value, setValue] = useState({ ...ALL_ON, ...(initial || {}) })
  const [busy, setBusy] = useState(false)
  useEffect(() => setValue({ ...ALL_ON, ...(initial || {}) }), [initial])
  const dirty = JSON.stringify(value) !== JSON.stringify({ ...ALL_ON, ...(initial || {}) })
  const none = !METHODS.some((m) => value[m.key])

  const save = async () => {
    setBusy(true)
    try {
      await platformSettingsAPI.set(KEY, { level: "vertical", scopeId: module.key, value })
      await platformSettingsAPI.invalidateCache().catch(() => {})
      toast.success(`${module.label} payment methods saved`)
      onSaved()
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5">
      <h2 className="text-base font-semibold text-neutral-900">{module.label}</h2>
      <div className="mt-3 grid gap-2">
        {METHODS.map(({ key, title, Icon, text }) => (
          <label key={key} className="flex cursor-pointer items-start gap-3 rounded-xl border border-neutral-200 p-3 hover:border-neutral-400">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4"
              checked={!!value[key]}
              onChange={(e) => setValue((v) => ({ ...v, [key]: e.target.checked }))}
              aria-label={`${title} for ${module.label}`}
            />
            <span className="rounded-lg bg-neutral-100 p-2 text-neutral-700"><Icon className="h-4 w-4" /></span>
            <span>
              <span className="block text-sm font-medium text-neutral-900">{title}</span>
              <span className="block text-xs text-neutral-500">{text}</span>
            </span>
          </label>
        ))}
      </div>
      {none ? <p className="mt-2 text-xs text-red-600">Keep at least one method on, or customers cannot pay.</p> : null}
      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={save}
          disabled={busy || !dirty || none}
          className="inline-flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Save
        </button>
      </div>
    </section>
  )
}

const WALLET_KEY = "wallet.enabled"

/**
 * The customer wallet as a whole. Off: the customer apps show no wallet at all (no balance, no add money, no pay-from-wallet,
 * no cashback), and the server refuses wallet payments and top-ups. Server side: core/orders/paymentMethods.js (isWalletEnabled).
 */
function WalletSwitch({ enabled, onSaved }) {
  const [busy, setBusy] = useState(false)
  const toggle = async () => {
    setBusy(true)
    try {
      await platformSettingsAPI.set(WALLET_KEY, { level: "global", scopeId: "*", value: !enabled })
      await platformSettingsAPI.invalidateCache().catch(() => {})
      toast.success(!enabled ? "Customer wallet is on" : "Customer wallet is off")
      onSaved()
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save")
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-neutral-900"><Wallet className="h-4 w-4" /> Customer wallet</h2>
          <p className="mt-1 text-xs text-neutral-500">
            On: customers have a wallet (balance, add money, pay from wallet, cashback). Off: the wallet is removed from the customer apps completely
            and wallet payments are refused. Set the refund destination in the cancellation policy to the original payment method while it is off.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Customer wallet"
          onClick={toggle}
          disabled={busy}
          className={"relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 " + (enabled ? "bg-emerald-500" : "bg-neutral-300")}
        >
          <span className={"absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition " + (enabled ? "left-5" : "left-0.5")} />
        </button>
      </div>
    </section>
  )
}

export default function PaymentMethodsSettings() {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [values, setValues] = useState({})
  const [walletOn, setWalletOn] = useState(true)

  const load = useCallback(async () => {
    setError("")
    try {
      const out = {}
      for (const m of MODULES) {
        const res = await platformSettingsAPI.explain(KEY, { vertical: m.key })
        out[m.key] = res?.data?.data?.effective || null
      }
      setValues(out)
      const w = await platformSettingsAPI.explain(WALLET_KEY, {})
      setWalletOn(w?.data?.data?.effective !== false)
    } catch (err) {
      setError(err?.response?.data?.message || "Could not load the payment methods.")
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold text-neutral-900">Payment methods</h1>
        <p className="mt-1 text-sm text-neutral-500">Choose how customers can pay. The app shows only the methods that are on. Orders already placed are not affected.</p>
      </header>
      {loading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-neutral-500" /></div>
      ) : error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error} <button type="button" className="underline" onClick={() => { setLoading(true); load() }}>Try again</button>
        </div>
      ) : (
        <>
          <WalletSwitch enabled={walletOn} onSaved={load} />
          {MODULES.map((m) => <ModuleCard key={m.key} module={m} initial={values[m.key]} onSaved={load} />)}
        </>
      )}
    </div>
  )
}
