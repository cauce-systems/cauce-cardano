# Pitch deck

- [`cauce-pitch.pdf`](cauce-pitch.pdf): the deck, 15 slides, 16:9.
- [`pitch.html`](pitch.html): its source. One `<section class="slide">` per page.
- `img/`: dashboard screenshots, light theme: `#/pool` read live from preprod on
  Dec 11; `#/points` and `#/providers` on sample data (they say so).
- `fonts/`: Instrument Sans and Newsreader, the dashboard's fonts (SIL Open Font License, see the `LICENSE-*` files).

Re-export from the repository root:

```bash
just pitch
```

It prints `pitch.html` with headless Chrome (`export.sh`); set `CHROME` to the
binary if it isn't found. Open `pitch.html` in a browser to preview.

Every figure comes from `spec/settlement.md`, `spec/pool.md`,
`docs/how-it-works.md`, `README.md`, `off-chain/src/points.ts` (the 1.5 ADA
sent with new points, the 10 ADA minimum), `off-chain/src/stack/stack.ts` (the
demo relayer's 5 ADA limit: $2 per order at 2.5 ADA per USD) or, for status,
the GitHub issues and pull requests. The slides show no issue or PR numbers:
they are for the jury.
Slide 4's category scores come from slide 5 of the
[hackathon kickoff](https://alwaystrue.io/hackathon/kickoff).
The yield scenario's volumes and pool size are assumptions, and the slide says
so. Every slide from 3 on except 6 carries status, above all 14: when a piece
changes state on GitHub, update them, then re-export.

To refresh the screenshots, with `just frontend` running (reading preprod, so `INDEXER_URL` and
`GATEWAY_URL` blank in `.env`):

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --blink-settings=preferredColorScheme=1 --force-device-scale-factor=2 --window-size=1440,900 --virtual-time-budget=20000 --screenshot=docs/pitch/img/pool.png "http://localhost:5173/#/pool"
```

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --blink-settings=preferredColorScheme=1 --force-device-scale-factor=2 --window-size=1440,900 --virtual-time-budget=20000 --screenshot=docs/pitch/img/providers.png "http://localhost:5173/#/providers"
```

The points screen reads preprod too, where nobody holds points. For the sample
data in the deck, start the dashboard with any value that isn't a policy id,
`VITE_POINTS_POLICY=sample just frontend`, then:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --blink-settings=preferredColorScheme=1 --force-device-scale-factor=2 --window-size=1440,900 --virtual-time-budget=20000 --screenshot=docs/pitch/img/points.png "http://localhost:5173/#/points"
```

On Linux containers or CI, add `--no-sandbox` through `CHROME_FLAGS`.
