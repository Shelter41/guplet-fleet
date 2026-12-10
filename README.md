# guplet fleet

A pixel-art terminal dashboard for your [guplet](https://guplet.com) fleet. Each gup is a pixel-art submarine. Running gups cruise with headlights and bubble trails. Paused and stopped gups settle on the seabed with their lights off. Hull size follows the gup's resources, and the reef changes with your local time.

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
| ← / → / Tab | Select a gup |
| ↓ / ↑ / k | View the seabed, return to open water, or toggle between them |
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

Forked from [Boat Fleet](https://github.com/alecharmon/boat-fleet) by Alec Harmon. The terminal renderer and reef scenery come from that project. The reef was originally pixelated with [codixel](https://github.com/mankidev/codixel) from references that were not included upstream. The submarine sprites are original and live in [assets/submarines.json](assets/submarines.json).

Released under the [MIT license](LICENSE).
