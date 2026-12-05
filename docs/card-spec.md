# Card spec (automation input)

A card spec is a small JSON object. `npm run render` accepts one spec or an array.
Spellforge passes it to Card Conjurer's own import pipeline, so Card Conjurer chooses
the frame colour, legend crown and P/T box automatically.

```json
{
  "name": "Tidecaller Archivist",
  "manaCost": "{2}{U}{U}",
  "typeLine": "Legendary Creature — Merfolk Wizard",
  "rules": "Flying\n{T}: Draw a card, then discard a card.",
  "flavor": "Optional flavour text.",
  "power": "2",
  "toughness": "4",
  "loyalty": null,
  "rarity": "rare",
  "artist": "Artist name",
  "setCode": "SPF",
  "collectorNumber": "002",
  "language": "en",
  "art": "art/tidecaller.png",
  "frame": "M15Regular-1"
}
```

| Field | Notes |
| --- | --- |
| `name`, `typeLine` | Required. Use an em dash (—) in type lines. |
| `manaCost` | Brace notation: `{2}{W}{U}`, `{X}{R}`, hybrid `{W/U}`, Phyrexian `{G/P}`. |
| `rules` | Newlines separate abilities. Symbols like `{T}` render inline. Card Conjurer text codes (`{i}`, `{/i}`, `{lns}`, `{flavor}` …) also work. |
| `art` | Local path (relative to the JSON file), `https://` URL, or `data:` URL. |
| `frame` | Card Conjurer auto-frame style; overrides `--frame`. |

Anything with `frames` and `text` keys is treated as a full Card Conjurer card object
(for example a saved `.sfcard`'s `card` field) and rendered exactly as saved.
