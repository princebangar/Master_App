import React from "react"

/**
 * "When is this item served?": the weekdays and the meal times, several of each. Nothing chosen means every day / all day.
 * The same two lists the restaurant app sends and the backend stores (availableDays, mealTimes; see Backend-v2 menu/availability.js).
 */
export const DAY_OPTIONS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
export const MEAL_OPTIONS = [
  { key: "breakfast", label: "Breakfast", part: "Morning" },
  { key: "lunch", label: "Lunch", part: "Afternoon" },
  { key: "snacks", label: "Snacks", part: "Evening" },
  { key: "dinner", label: "Dinner", part: "Night" },
  { key: "late_night", label: "Late night", part: "After 11 PM" },
]

// Add or remove one choice; choosing every one is the same as choosing none, so it goes back to "no limit".
const toggleIn = (list, value, total) => {
  const next = list.includes(value) ? list.filter((x) => x !== value) : [...list, value]
  return next.length >= total ? [] : next
}

function Chip({ on, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`px-3.5 py-1.5 rounded-full text-sm font-medium border transition-colors ${
        on ? "bg-emerald-700 text-white border-emerald-700" : "bg-white text-slate-700 border-slate-300 hover:border-emerald-500"
      }`}
    >
      {children}
    </button>
  )
}

export default function ServingPicker({ days = [], meals = [], onDaysChange, onMealsChange }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
      <p className="text-sm font-semibold text-slate-800">When is this item served?</p>
      <p className="text-xs text-slate-500 mt-0.5">
        Customers see the item only on these days and at these meal times. Leave "Every day" and "All day" on to serve it always.
      </p>

      <p className="text-xs font-semibold text-slate-600 mt-3 mb-1.5">Days</p>
      <div className="flex flex-wrap gap-2">
        <Chip on={days.length === 0} onClick={() => onDaysChange([])}>Every day</Chip>
        {DAY_OPTIONS.map((d) => (
          <Chip key={d} on={days.includes(d)} onClick={() => onDaysChange(toggleIn(days, d, DAY_OPTIONS.length))}>
            {d.slice(0, 3)}
          </Chip>
        ))}
      </div>

      <p className="text-xs font-semibold text-slate-600 mt-3 mb-1.5">Meal time</p>
      <div className="flex flex-wrap gap-2">
        <Chip on={meals.length === 0} onClick={() => onMealsChange([])}>All day</Chip>
        {MEAL_OPTIONS.map((m) => (
          <Chip key={m.key} on={meals.includes(m.key)} onClick={() => onMealsChange(toggleIn(meals, m.key, MEAL_OPTIONS.length))}>
            {m.label} <span className="opacity-70">· {m.part}</span>
          </Chip>
        ))}
      </div>
    </div>
  )
}
