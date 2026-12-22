# 🏁 Sunset Grand Prix

[![make.fun · best-kart-racer-game-20261222-1600](https://make.fun/badge/best-kart-racer-game-20261222-1600.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)
[![rank](https://make.fun/badge/best-kart-racer-game-20261222-1600/bailinlong1-collab/kart-racer-game-20261222/rank.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)
[![reward](https://make.fun/badge/best-kart-racer-game-20261222-1600/bailinlong1-collab/kart-racer-game-20261222/reward.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)

A complete **kart racer** in plain static files — no build step, no network
requests, no dependencies, no asset files. Eight racers, three laps, two
circuits: **Sunset Bay** at golden hour and **Neon Harbor** after dark. You
start 4th on the grid. The other seven have names, racing lines, and items of
their own.

![Golden hour on Sunset Bay, turbo in hand](screenshots/2-race.jpg)

## Play

Serve the `game/` folder with any static server and open it in desktop Chrome:

```sh
cd game && python3 -m http.server 8080
# then open http://localhost:8080
```

Or from the repository root: `node serve.ts` (Node 22).

| Key | Action |
| --- | --- |
| ↑ / W | accelerate |
| ↓ / S | brake |
| ← → / A D | steer (also picks the circuit on the title screen) |
| Space | use item |
| Shift + steer | drift — hold through the bend, release for a boost |
| P / Esc | pause · R restart · T title · M mute |

Touch controls appear on mobile. Enter starts the race.

## The race

- **Pseudo-3D road** — segment projection with hills, banked-feeling curves,
  fog, parallax mountains or harbour towers, a banded retro sun (or a crescent
  moon and stars), palms, billboards, chevron boards before the sharp bends.
- **Seven AI rivals** — MOMO, PICO, SORA, HANA, GORO, YUKI and TAIGA take a
  racing line, brake for hairpins, jostle for position, grab item boxes and
  use what they get. Gentle rubber-banding keeps the pack honest; a clean
  race wins by a kart length, not a lap.
- **Item boxes** — five across the road, nine rows a lap, with a roulette
  slot. Leaders draw bananas; trailers draw turbos and stars. **Turbo** for
  raw speed, **shell** hunts the kart ahead, **banana** waits behind you,
  **star** makes you briefly untouchable — and anyone you touch spins.
- **Drift boosts** — hold Shift and steer at speed: sparks go white → blue →
  orange, and releasing pays out a boost scaled to the charge.
- **Full race furniture** — countdown lights, live position and standings
  tower, lap and split times, a minimap integrated from the circuit's own
  curves with every kart plotted, speedometer, final-lap banner, confetti
  results table with everyone's times, best time kept per circuit.
- **Synthesised sound** — a two-stroke engine whose pitch follows your speed,
  countdown beeps, item jingles, boost whooshes, spins and fanfares, all
  WebAudio, no audio files.

| Title & circuit pick | Item chaos mid-race |
| --- | --- |
| ![Sunset Grand Prix title screen](screenshots/1-title.jpg) | ![Spun out while holding a shell](screenshots/3-item.jpg) |

![You win — full results table](screenshots/4-finish.jpg)

## Layout

- `game/index.html` — page shell and touch controls
- `game/styles.css` — frame and touch buttons
- `game/src/track.js` — circuit definitions, segment builder, minimap outline
- `game/src/main.js` — physics, AI, items, renderer, HUD, screens
- `game/src/audio.js` — synthesised engine and effects
- `main.ts` / `vendor/makefun-game.ts` — make.fun entry point and dossier
- `screenshots/` — real frames from `?shot=title|race|item|finish&seed=7`,
  which plays the actual rules forward with an autopilot, so every screenshot
  is an honest, reproducible frame of the game

## Notes

Deterministic under `?seed=N`: grid order, item rolls and screenshot scenes
reproduce exactly. The simulation steps at a fixed 60 Hz whatever the display
rate. Everything is drawn with canvas paths — there are no images to load and
nothing to fetch, so it runs offline from a folder.
