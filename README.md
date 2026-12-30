[![Watch MBS gameplay on YouTube — AH-64 Apache and MQ-9 Reaper](docs/banner.png)](https://youtu.be/uEYcFmt5ITs)

# Modular Battlespace Simulator (MBS)

Simulator by **[NEO X1](https://www.youtube.com/@NEOX1_11)** · **[▶ Watch gameplay on YouTube](https://youtu.be/uEYcFmt5ITs)** · [Install and play](#install-and-play) · [Your first mission](#your-first-mission)

Play the same mission from two different seats. In the **AH-64E Apache**, you work the cockpit displays while your pilot banks over the city. In the **MQ-9A Reaper**, you follow the streets from a ground station as the aircraft circles at 15,000 feet.

| Apache gunner in rain | Reaper sensor operator in dust |
| --- | --- |
| [![Apache cockpit and thermal display](docs/Apache-Rain.png)](docs/Apache-Rain.png) | [![Reaper ground station and camera feed](docs/MQ9-Dust.png)](docs/MQ9-Dust.png) |

Choose from six fictional missions across Aleppo, Herat, Kandahar, Mogadishu, Panama City, Raqqa and Sana’a. Switch between daylight and thermal cameras, follow radio calls and review your recording after the sortie.

MBS runs on JavaScript and WebGPU with Vite and Electron. See the [credits](CREDITS.md) for artwork and map sources, including [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

## Install and play

You’ll need a computer with a WebGPU-capable graphics driver, a keyboard and a mouse. The desktop app uses Electron. This download contains the **source code** and all the game assets.

1. Install [Node.js](https://nodejs.org/en/download) with npm. Use Node.js 24 or a recent 22.x release (22.12 or newer).
2. [Download the game ZIP](https://github.com/NEO-X1/modular-battlespace-simulator/archive/refs/heads/main.zip) and extract it. You can also choose **Code → Download ZIP** on GitHub.
3. Open the extracted folder that contains `package.json`. On Windows, click the File Explorer address bar, type `cmd` and press **Enter**.
4. Run these two commands, one at a time. Stay online through the first launch so npm can install the dependencies and Electron can download the desktop runtime.

```sh
npm ci
npm run app
```

**Next time** on Windows, double-click **Play MBS.bat**. You can also run `npm run app` again from the project folder.

<details>
<summary>Install with Git or run in a browser</summary>

```sh
git clone https://github.com/NEO-X1/modular-battlespace-simulator.git
cd modular-battlespace-simulator
npm ci
npm run app
```

For a browser session, run `npm run dev` in place of `npm run app`. Open the local URL printed in the terminal in a WebGPU-capable browser. Keep the terminal open while playing. Press **Ctrl+C** in the terminal to stop the server.

</details>

## Your first mission

| Mission setup | Replay with highlights |
| --- | --- |
| [![MBS scenario, city and aircraft selection](docs/Mission-Setup.png)](docs/Mission-Setup.png) | [![Recorded Apache sensor display with a row of replay bookmarks](docs/Mission-Replay.png)](docs/Mission-Replay.png) |

1. Select a scenario, city and aircraft. Try **Day** and **Clear** for a first look at the streets. The aircraft flies automatically while you operate the camera.
2. Open **Full briefing** to see the objective, bonus task and rules. **Controls** lists shortcuts for your aircraft. Turn on **Record replay** if you want to watch the mission later.
3. Choose **Load mission** if prompted. Wait for **Ready**, then choose **Begin sortie**. The first load may take a little longer while the graphics shaders compile.
4. Drag the camera view to look around. Scroll to zoom in stages. Press **M** to compare daylight and thermal views.
5. Press **Esc → Back to Menu** to try another aircraft or scenario. Save your replay before loading a new mission.

**Weather** defaults to Dynamic. Conditions evolve during the flight, with showers in greener cities, dust in drier districts and mist around dawn. Select Clear, Rain, Fog or Dust storm for a particular setting. Weather can also be changed from the pause menu. The Apache flight page and MQ-9 map show the current conditions and wind speed.

### Quick controls

| Input | Action |
| --- | --- |
| Drag on the picture | Move the camera |
| Mouse wheel or **Q** / **E** | Zoom out or in by one stage |
| **M** | Switch between daylight and thermal cameras |
| **P** | Swap white-hot and black-hot thermal views |
| **Z** | Enlarge or restore the sensor display |
| Hold **I** in the Apache | Highlight interactive cockpit controls |
| **Esc** | Pause or resume |
| **F11** in the desktop app | Toggle window fullscreen |

## Mission replay

Enable **Record replay** during setup for either aircraft, or start recording from pause. The clip includes the sensor picture, its instrument overlay and game audio. It excludes the rest of the cockpit, the desktop and the microphone. Recording pauses with the game and finishes automatically at debrief.

To watch before the mission ends, pause and select **Stop recording**, then **Review**. At debrief choose **Review video**. Select a highlight to jump back to just before that event. Highlights are available in the game only. Use **Save WebM** before starting a new recording or loading another mission. Clips stay local and are limited to 1280 × 900, 20 frames per second and approximately 128 MiB.

## Displays

- Press **Z** to enlarge or restore the sensor picture. Press **Esc** to pause. Choose **Back to Menu** from pause or the results screen to select a new scenario without closing the game.
- On the Apache, hold **I** to reveal clickable controls. The cockpit follows aircraft motion and respects the operating system's reduced-motion setting.
- On the MQ-9, drag the divider beside the flight path to change panel width. Double-click to reset. **BRT** adjusts video brightness independently of thermal level and gain. The side panel appears on windows at least 1000 by 630 pixels.
- The MQ-9 header still offers **REC** for a quick silent clip, **STOP** and **REVIEW**. Use **Record replay** to include game audio.
- **Other Crews** in the pause menu controls background voices separately per aircraft.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| The terminal cannot find npm | Install Node.js with npm, reopen the terminal and check `node --version` and `npm --version`. |
| npm cannot find the project or lockfile | Open the folder containing both `package.json` and `package-lock.json`. Extract the ZIP first. |
| The game reports that WebGPU is unavailable | Update your graphics driver and try the desktop app. For browser play, check that hardware acceleration is enabled. |
| The sensor view fills the window | Press **Z** to restore the cockpit or station. **F11** controls the desktop window separately. |

## Development and assets

To create a Windows desktop build, run `npm run package`. The launcher is `release/MBS-win32-x64/MBS.exe`. Keep it with the other files in that folder.

Run `node --test tests/*.test.js` for the tests and `npm run build` for a production build. The app reads converted assets from `public/`. Keep that directory with the source. The original art, conversion cache, previous prototypes, generated builds and installed dependencies are excluded from Git. Keep a separate backup of original assets if you plan to edit or reconvert them.

## License

The [MIT license](LICENSE) covers the MBS source code, including original contributions by NEO X1 and [Tidewater](https://github.com/dgreenheck/tidewater) code by DRG Software Solutions LLC. Keep both copyright notices and the MIT permission notice when distributing copies or substantial portions of the code.

Bundled assets have separate terms. See [credits and attribution](CREDITS.md) for sources, changes and license notices.

- **Map data** — [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright), licensed under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
- **TEDAC display and pickup models** — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Retain the creator credits, license link and modification details.
- **Microsoft Rocketbox characters** — [Microsoft’s MIT notice](public/models/people/LICENSE-Rocketbox.md).
- **Other artwork, textures and audio** — Check the [asset credits](CREDITS.md) and applicable permissions before reuse. The code license does not grant rights to these files.
