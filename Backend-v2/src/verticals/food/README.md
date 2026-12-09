# food

Restaurants and food ordering.

Owns: restaurants, menu, dining, food offers, food landing content, search, chat, food
admin, the Petpooja integration, and food's recurring jobs and socket events.

Does not own: cart, checkout, orders, rider delivery, returns, settlement. Those are in
`engines/commerce` and are shared with grocery and medical. Food supplies its own rules
(restaurant open hours, prep time, FSSAI, dining) and the engine does the rest.

May import from: `engines/`, `core/`, `platform/`.
Must not import from: other verticals.

See `Backend-v2/STRUCTURE.md` for the full map.
