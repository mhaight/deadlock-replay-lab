# Deadlock Replay Lab

Open-source Deadlock replay analyzer that runs entirely in your browser. Drop a `.dem` replay and get damage, mitigation, healing, crowd control and items in 10-second detail, round by round. **Your replay is never uploaded**: there is no server, and the page is not allowed to send data anywhere.

## What you get

- **Every chart per 10 seconds or as a running total**, with drag-to-zoom, full-page view and per-round filtering for Street Brawl.
- **Damage**: dealt and taken by type, by ability or item, and by player.
- **Mitigation**: how much each hit lost to resist, barrier or immunity. It's broken down by type, by attacker and their item, and by the defender's own items. Landed vs mitigated is drawn side by side, with averages per hit for every weapon and ability.
- **Healing**: by source and by healer, plus healing prevented by anti-heal items (who, with what, and which of your heals got cut).
- **Items**: a purchase timeline, builds at any moment, enhanced items (Street Brawl) with their real stats, and stack counts over time.
- **Doorman's Hotel Guest**: every stay in the Baroness Hotel, and whether the guest escaped in time.
- **Tooltips you can pause**: hold Alt (or click a chart) to see a player's build or an item's stats and stacks at that moment.

## Use it

1. In Deadlock, open **Match History**, pick a match and choose **Download Replay**. The game saves it to `Steam\steamapps\common\Deadlock\game\citadel\replays\`.
2. Open the site and drop the `.dem` file on it, or click **Choose replays**. In Chrome or Edge you can also **Open replays folder** once, and new replays will be listed for you.
3. Pick which player you are. Wins, losses and your hero then show in your match list.

Analyzed matches are saved in your browser's own storage (IndexedDB), never the replay file itself. **Delete all my data** in the sidebar removes everything.

## Privacy, and how to check it

- The replay is read with the browser's File API inside a Web Worker on your computer.
- The page has a strict [Content Security Policy](index.html) (`default-src 'self'`). Everything it loads (scripts, data, icons, fonts) comes from this repository, and it cannot contact any other server.
- There are no analytics, cookies, accounts or ads.

To check it yourself, open your browser's developer tools, switch to the **Network** tab, and analyze a replay. You will only see the site's own static files.

## How the numbers are made

- **Exact, every tick:** net worth, levels, K/D/A, last hits, healing counters, health, items (including when an item was enhanced) and every damage hit.
- **Exact, every ~3 minutes:** Valve's own post-match tables, stored inside the replay. These cover mitigation by type and by the attacker's item, healing by source, healing prevented and crowd control.
- **Estimated:** splitting those Valve totals into 10-second points, weighted by the matching hits, debuff uptime and observed healing. Charts that do this are labeled; their totals are still exact.

The analysis was checked against an earlier Python version built on [boon](https://github.com/pnxenopoulos/boon). On 8 replays it matches Valve's final numbers, kills, rounds and every calibrated total.

## Develop

No build step: it's plain HTML, CSS and ES modules. Serve the folder with any static server, for example:

```
python -m http.server 8000
```

then open http://localhost:8000. Opening `index.html` straight from disk won't work, because browsers block module workers on `file://`.

| Path | What |
|---|---|
| `js/worker.js` | Web Worker: parse + analyze one replay |
| `js/analysis/extract.js` | one streaming pass over the replay with `@deademx/deadlock` |
| `js/analysis/postmatch.js` | decoder for Valve's post-match protobuf |
| `js/analysis/analyze.js` | 10-second series, Valve calibration, resist model, Hotel Guest stays |
| `js/app.js`, `css/app.css`, `index.html` | the interface |
| `js/store.js` | IndexedDB storage |
| `data/gamedata.json`, `data/icons/` | item, ability and hero data and icons (game data © Valve) |
| `vendor/` | the replay parser (MIT) |

## License

MIT, see [LICENSE](LICENSE). Third-party parts and game assets are listed in [NOTICE.md](NOTICE.md). Deadlock is a trademark of Valve Corporation; this project is not affiliated with Valve.
