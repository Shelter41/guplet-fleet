# guplet fleet

A pixel-art terminal dashboard for your [guplet](https://guplet.com) fleet. Each gup is a ship. Running gups sail, starting gups keep their sails furled, and paused or stopped gups settle in the graveyard. Ship size follows the gup's resources, Claude Code and Codex images fly their own colors, and the harbor changes with your local time.

![The guplet fleet demo in a terminal](assets/guplet-fleet.png)

## Run

Use Node.js 24 or later and a true-color terminal.

```sh
git clone https://github.com/Shelter41/guplet-fleet.git
cd guplet-fleet
npm ci
npm start -- --demo
```

Demo mode works offline with a sample fleet. For your live fleet, install the [guplet CLI](https://console.guplet.com/docs) and sign in. The dashboard uses the CLI's current credentials and team.

```sh
guplet login
npm start
```

| Key | Action |
| --- | --- |
| ← / → / Tab | Select a ship |
| ↓ / ↑ / k | Dive, surface, or toggle between them |
| i | Gup details |
| e | Lifecycle events for the selected gup |
| Enter / d | Open the browser desktop on a running gup with desktop support |
| p | Pause and keep memory |
| r | Resume a paused gup or start a stopped one |
| s twice | Stop and keep the disk |
| x twice | Permanently delete |
| g | Refresh |
| ? / q | Help / quit |

Set `GUPLET_BIN` to use a CLI outside your PATH. Set `GUPLET_FLEET_TIME=day` or `GUPLET_FLEET_TIME=night` to override the local clock. `GUPLET_FLEET_DEMO=1` also enables demo mode.

## Credits

Forked from [Boat Fleet](https://github.com/alecharmon/boat-fleet) by Alec Harmon. The terminal renderer, original ship and harbor art, and asset tools come from that project. The checked-in assets are ready to use. The asset tools were originally run with [codixel](https://github.com/mankidev/codixel) against reference images that were not included upstream.

Released under the [MIT license](LICENSE).
