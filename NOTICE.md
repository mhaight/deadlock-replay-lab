# Notices

Deadlock Replay Lab's own code is MIT licensed (see `LICENSE`). It includes or is built from:

| What | Where | License / owner |
|---|---|---|
| `@deademx/deadlock` 5.3.0 replay parser by Igor Losev | `vendor/deadem-deadlock.min.js` | MIT, see `vendor/LICENSE-deadem` |
| Jost typeface by indestructible type* | `fonts/` | SIL Open Font License 1.1, see `fonts/OFL.txt` |
| Item, ability and hero data shaped with the [boon-data](https://github.com/pnxenopoulos/boon-data) catalogs | `data/gamedata.json` | Build scripts MIT; the game data itself belongs to Valve |
| Item, ability and hero icons, names and descriptions | `data/` | © Valve Corporation |

Deadlock is a trademark of Valve Corporation. This project is not affiliated with or endorsed by Valve.
Game art, names and text are included only to label your own match data, and remain Valve's property.
If you are a rights holder and want something removed, open an issue.

The post-match decoder (`js/analysis/postmatch.js`) uses field numbers from Valve's published
protobuf definitions, as vendored in boon's `boon-proto` crate (MIT).
