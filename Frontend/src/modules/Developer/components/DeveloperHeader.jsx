import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { ChevronDown, LogOut, Menu, Search, User } from "lucide-react"
import { Dialog, DialogContent, DialogTitle } from "@food/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@food/components/ui/dropdown-menu"
import { developerAPI } from "../api"
import { searchMenu } from "../menu"

export default function DeveloperHeader({ brand, user, onMenuClick }) {
  const navigate = useNavigate()
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState("")
  const results = searchMenu(query).flatMap((g) => g.items)

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setSearching(true)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const go = (to) => {
    setSearching(false)
    setQuery("")
    navigate(to)
  }

  return (
    <header className="sticky top-0 z-50 shrink-0 border-b border-neutral-200 bg-white shadow-sm">
      <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2 sm:px-6 sm:py-3">
        <div className="flex min-w-0 items-center gap-1 sm:gap-3">
          <button type="button" onClick={onMenuClick} aria-label="Toggle menu" className="shrink-0 rounded-md p-2 text-neutral-700 hover:bg-neutral-100 lg:hidden">
            <Menu className="h-6 w-6" />
          </button>
          <button type="button" onClick={() => navigate("/developer")} className="flex min-w-0 items-center">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white sm:h-12 sm:w-12">
              <img src={brand.logo} alt="" className="h-9 w-9 object-contain sm:h-10 sm:w-10" />
            </span>
            <span className="ml-1 hidden max-w-40 truncate text-xl font-extrabold tracking-tight text-red-600 sm:block">{brand.name}</span>
          </button>
        </div>

        <div className="mx-4 hidden max-w-md flex-1 justify-center md:flex xl:mx-8">
          <button type="button" onClick={() => setSearching(true)} className="flex w-full items-center gap-2 rounded-full border border-neutral-200 bg-neutral-100 px-4 py-2 text-neutral-700 hover:bg-neutral-200">
            <Search className="h-4 w-4" />
            <span className="flex-1 text-left text-sm">Search</span>
            <span className="rounded border border-neutral-200 bg-white px-2 py-0.5 text-xs text-neutral-600">Ctrl+K</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => setSearching(true)} aria-label="Search" className="flex h-10 w-10 items-center justify-center rounded-full border border-neutral-200 bg-neutral-50 text-neutral-700 md:hidden">
            <Search className="h-5 w-5" />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="Account" className="flex items-center gap-2 rounded-md border-l border-neutral-200 py-1 pl-3 pr-2 hover:bg-neutral-100">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-neutral-100 text-neutral-700"><User className="h-5 w-5" /></span>
                <span className="hidden text-left md:block">
                  <span className="block text-sm font-medium text-neutral-900">{user?.name || "Developer"}</span>
                  <span className="block text-xs text-neutral-500">{user?.email}</span>
                </span>
                <ChevronDown className="hidden h-4 w-4 text-neutral-500 md:block" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-[80] w-48 bg-white">
              <DropdownMenuItem onClick={developerAPI.logout} className="cursor-pointer text-red-600">
                <LogOut className="mr-2 h-4 w-4" /> Log out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <Dialog open={searching} onOpenChange={setSearching}>
        <DialogContent aria-describedby={undefined} className="z-[90] max-w-md bg-white p-4">
          <DialogTitle className="text-base">Search</DialogTitle>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && results[0]) go(results[0].to) }}
            placeholder="Search pages..."
            className="w-full rounded-lg border border-neutral-200 px-3 py-2 text-sm outline-none focus:border-neutral-900"
          />
          <div className="max-h-72 overflow-y-auto">
            {!results.length && <p className="py-6 text-center text-sm text-neutral-500">Nothing found</p>}
            {results.map(({ to, label, icon: Icon }) => (
              <button key={to} type="button" onClick={() => go(to)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-neutral-100">
                <Icon className="h-4 w-4 text-neutral-600" /> {label}
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </header>
  )
}
