# 🩺 Laptop Doctor

A local health dashboard for Windows laptops. It shows what is slowing your PC down, what is filling the disk and what is out of date, explains each finding in plain language, and lets you fix most of it from the same page.

It runs on your own machine, has no npm dependencies, and only makes changes when you click. Anything destructive asks first.

## Why use it

| Instead of… | Laptop Doctor… |
|---|---|
| Opening Task Manager, Settings, Disk Cleanup and Device Manager separately | Puts memory, startup, storage, apps, updates and drivers in one place |
| Guessing which process matters | Groups processes by program and says what each known one is and whether it is safe to end |
| Trusting a "cleaner" that deletes things silently | Shows what will be removed and how much space it frees, then asks |
| Finding old app folders by hand | Finds folders left behind by uninstalled apps, and large caches of installed ones |
| Downloading drivers from random sites | Points to Windows Update, the laptop maker, Intel or NVIDIA |

## How it can improve your laptop

- **Speed:** find memory-hungry and forgotten background processes, turn off startup apps you don't need, and set optional services to start only when needed.
- **Disk space:** clear temp files and caches, find leftovers, large files, files untouched for over a year, and exact duplicates.
- **Security:** see installed software that no longer gets security fixes, and update apps through winget.
- **Stability:** see BIOS and driver age, compare Windows Update offers with what is installed, and create a restore point first.
- **Developer machines:** measure Gradle, npm, Android emulator, SDK and old IDE folders, and get Microsoft Defender exclusion suggestions for build folders. Exclusions speed up builds, but Defender stops scanning those folders, so add only ones you trust.

## Getting started

You need Windows 10 or 11 and [Node.js](https://nodejs.org) (a current LTS version). App updates also need [winget](https://learn.microsoft.com/windows/package-manager/winget/), which is included with current Windows versions.

1. Download the project: **Code → Download ZIP** and extract it, or run

   ```powershell
   git clone https://github.com/abdulwaheed18/laptop-doctor.git
   ```

2. Double-click **`Start Laptop Doctor.cmd`**.
3. Your browser opens `http://127.0.0.1:7777`. Keep the black window open while you use the tool; close it to stop.

Some fixes need administrator rights. Use **Restart as admin** in the sidebar when you need them.

To use another port, set the `LD_PORT` environment variable.

## Pages

| Page | What it does |
|---|---|
| **Dashboard** | Health score, live CPU and memory, drive space, battery, and a ranked list of improvements |
| **Memory & apps** | Running programs grouped with memory and CPU use; end the ones you don't need |
| **Startup & services** | Startup apps with advice and on/off switches; third-party services that can be set to Manual |
| **Apps & leftovers** | Installed apps by size, uninstall, and folders left behind by removed apps |
| **Updates & drivers** | Outdated apps, unsupported software, BIOS and driver age, and where to get the right version |
| **Cleanup** | Temp files, Recycle Bin, browser and build caches, emulator data, old tool versions, hibernation file |
| **Disk explorer** | Folder sizes, largest files, old files, space by type, duplicate finder |
| **Speed tune-up** | Defender exclusions, power mode, visual effects, Storage Sense, TRIM, hardware advice |

## Safety and privacy

- **Local only.** The server listens on `127.0.0.1`, and API requests need a random token created at each start, so other websites can't control it.
- **No telemetry.** Laptop Doctor doesn't upload your data. The Updates page does use the internet: it asks winget and Windows Update what is available.
- **Dell laptops:** the button for Dell's driver page includes your service tag in the link, so Dell receives it when you click. The tag is also shown on the Updates page, so hide it before sharing screenshots.
- **You stay in control.** Deleting, uninstalling and ending programs ask for confirmation first. Startup on/off switches apply right away and can be switched back.
- **Recycle Bin first.** Files and leftover folders go to the Recycle Bin. Windows may permanently delete items too large for it.
- **Permanent deletion** is used for data that can be re-created, such as caches, temp files and old tool versions, and when you empty the Recycle Bin or delete a WSL distro.
- **Protected locations.** Windows and Program Files folders, drive roots and whole profile folders are refused in the Disk explorer.

Advice comes from built-in rules and can be wrong for your setup. Read each confirmation, and keep a backup of anything important.

## Suggestions and problems

Ideas are welcome:

- 💡 [**Suggest a feature**](https://github.com/abdulwaheed18/laptop-doctor/issues/new?template=suggestion.yml)
- 🐞 [**Report a problem**](https://github.com/abdulwaheed18/laptop-doctor/issues/new?template=bug.yml)

Both are also in the app's sidebar. You need a GitHub account, and issues are public, so leave out personal details.

Ideas being considered: a near-duplicate photo finder, and safely moving large folders to another drive.

## Project layout

| Path | Purpose |
|---|---|
| `server.js` | Local web server, analysis rules and actions |
| `ps/*.ps1` | PowerShell helpers for system information and actions |
| `public/index.html` | The dashboard |
| `Start Laptop Doctor.cmd` | Launcher |
