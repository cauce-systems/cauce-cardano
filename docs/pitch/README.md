# Pitch deck

- [`cauce-pitch.pdf`](cauce-pitch.pdf): the deck, 13 slides, 16:9.
- [`pitch.html`](pitch.html): its source. One `<section class="slide">` per page.
- `img/`: dashboard screenshots (`#/pool`, `#/providers`, light theme, sample data).
- `fonts/`: Instrument Sans and Newsreader, the dashboard's fonts (SIL Open Font License, see the `LICENSE-*` files).

Re-export from the repository root:

```bash
just pitch
```

It prints `pitch.html` with headless Chrome (`export.sh`); set `CHROME` to the
binary if it isn't found. Open `pitch.html` in a browser to preview.

Every figure comes from `spec/settlement.md`, `spec/pool.md`,
`docs/how-it-works.md` or `README.md`.
The yield scenario's volumes and pool size are assumptions, and the slide says
so. Slides 3, 4, 9, 10, 12 and 13 carry status: when any issue named on them
changes state, update them to match GitHub (the README's "What works today"
lags behind on Dec 11), then re-export.

To refresh the screenshots, with `just frontend` running:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --blink-settings=preferredColorScheme=1 --force-device-scale-factor=2 --window-size=1440,900 --virtual-time-budget=6000 --screenshot=docs/pitch/img/pool.png "http://localhost:5173/#/pool"
```

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --blink-settings=preferredColorScheme=1 --force-device-scale-factor=2 --window-size=1440,900 --virtual-time-budget=6000 --screenshot=docs/pitch/img/providers.png "http://localhost:5173/#/providers"
```

On Linux containers or CI, add `--no-sandbox` through `CHROME_FLAGS`.
