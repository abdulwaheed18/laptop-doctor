# 🩺 Laptop Doctor

A local health dashboard for Windows laptops. It shows what is slowing your PC down, what is filling the disk and what is out of date, explains each finding in plain language, and lets you fix most of it from the same page.

It runs on your own machine, has no npm dependencies, and only makes changes when you click. Anything destructive asks first.

**[⬇ Download the Windows installer](https://github.com/abdulwaheed18/laptop-doctor/releases/latest/download/LaptopDoctor-Setup.exe)** · [All releases](https://github.com/abdulwaheed18/laptop-doctor/releases) · [Other ways to install](#install)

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
- **Disk space:** clear temp files and caches, find leftovers, large files, files untouched for over a year, exact duplicates and similar photos. Move big folders to another drive without breaking the programs that use them.
- **Hardware:** see battery wear and drain, SSD wear and temperatures, and get a notification before a problem grows.
- **Security:** see installed software that no longer gets security fixes, and update apps through winget.
- **Stability:** see BIOS and driver age, compare Windows Update offers with what is installed, and create a restore point first.
- **Developer machines:** measure Gradle, npm, Android emulator, SDK and old IDE folders, and get Microsoft Defender exclusion suggestions for build folders. Exclusions speed up builds, but Defender stops scanning those folders, so add only ones you trust.

## Install

You need Windows 10 or 11. It was built and tested on Windows 11. App updates also need [winget](https://learn.microsoft.com/windows/package-manager/winget/), which is included with current Windows versions.

### Option 1: installer (easiest)

For 64-bit Intel and AMD PCs. You don't need Node.js or administrator rights.

1. Download [**LaptopDoctor-Setup.exe**](https://github.com/abdulwaheed18/laptop-doctor/releases/latest/download/LaptopDoctor-Setup.exe) (about 37 MB).
2. Open it. The installer isn't code-signed, so Windows SmartScreen may say it "protected your PC". To check the file first, compare its SHA-256 with the one on the [release page](https://github.com/abdulwaheed18/laptop-doctor/releases/latest):

   ```powershell
   Get-FileHash "$HOME\Downloads\LaptopDoctor-Setup.exe"
   ```

   If it matches and you trust this project, choose **More info → Run anyway**. Otherwise use option 2, which runs from readable source code.
3. Choose **Install**, then **Open**. Laptop Doctor opens in your browser, and its icon sits next to the clock.

### Option 2: from source

1. **Install Node.js.** Get the LTS version from [nodejs.org](https://nodejs.org), or run this in PowerShell:

   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```

   Open a new PowerShell window and check it with `node --version`.
2. **Get Laptop Doctor.** Choose **Code → Download ZIP** on this page and extract it (don't run it from inside the ZIP). Or, with Git:

   ```powershell
   git clone https://github.com/abdulwaheed18/laptop-doctor.git
   ```

3. **Start it.** Double-click **`Start Laptop Doctor.cmd`**. Windows may warn about a downloaded file; the launcher and all the code are plain text, so you can read them first.
4. Your browser opens `http://127.0.0.1:7777`. Keep the black window open while you use the tool; close it to stop.

There is no `npm install` step. Some fixes need administrator rights: use **Restart as admin** in the sidebar when you need them.

### Option 3: with an AI coding agent (Claude Code, Codex and similar)

These agents can run commands on your PC, so they can do the setup for you. Open one in the folder where you keep projects and paste:

```text
Install Laptop Doctor from https://github.com/abdulwaheed18/laptop-doctor on this Windows PC.
1. Read the README first.
2. Check that Node.js is installed. If not, ask me before installing the LTS version with winget.
3. Clone the repo here, or download the ZIP if Git is missing.
4. Read server.js and the ps folder, and tell me briefly what the tool can change on my PC.
5. Start it with "node server.js" and confirm http://127.0.0.1:7777 opens.
Do not clean, uninstall, end or update anything. I will do that in the dashboard.
```

Approve commands one at a time and read each one before you accept it.

### Option 4: with a chat assistant (Claude, ChatGPT and similar)

A normal chat can't run commands on your PC, but it can guide you. Paste:

```text
Help me install Laptop Doctor on Windows, one step at a time, and wait for me after each step.
README: https://github.com/abdulwaheed18/laptop-doctor
I am not a developer, so tell me exactly what to click or type.
If I get an error I will paste it here.
```

If the assistant can't open links, paste this README into the chat as well. Remove usernames and service tags from any error or screenshot you share.

### Change it with an AI agent

Open the `laptop-doctor` folder in your agent and describe the change, for example:

```text
Read README.md, server.js and public/index.html. Add a CSV export button to the Disk explorer's largest-files list.
Keep the project free of npm dependencies, keep the confirmation dialogs and path protections,
and test on another port with LD_PORT=7778. Do not run any cleanup action while testing.
```

### Build the installer yourself

You need Node.js on the PC you build on, because its `node.exe` goes into the installer. The licence text in `installer/node-LICENSE.txt` is for Node.js 26.13.0; replace it if you bundle another version.

```powershell
powershell -ExecutionPolicy Bypass -File installer\build.ps1
```

The result is `dist\LaptopDoctor-Setup.exe`.

### Update, move or remove

- **Update (installer):** download the newest installer and run it over the old version.
- **Remove (installer):** use **Settings → Apps → Installed apps**.
- **Update (source):** run `git pull` in the folder, or download the ZIP again, then restart Laptop Doctor.
- **Another port:** set the `LD_PORT` environment variable.
- **Remove (source):** turn off background checks on the Alerts page, close the black window and delete the folder. Delete `%LOCALAPPDATA%\LaptopDoctor` too if you don't need the activity list. Changes you made with the tool, such as disabled startup apps, stay as they are.

### If it doesn't start

| Problem | Fix |
|---|---|
| "Node.js is not installed" | Install Node.js, then open the launcher again |
| The browser doesn't open | Go to `http://127.0.0.1:7777` yourself |
| The port is used by another program | Run `$env:LD_PORT='7788'; node server.js` in PowerShell |
| "Needs administrator rights" | Click **Restart as admin** in the sidebar |

## Pages

| Page | What it does |
|---|---|
| **Dashboard** | Health score, live CPU and memory, drive space, battery, and a ranked list of improvements. Dark and light themes |
| **Memory & apps** | Running programs grouped with memory and CPU use; end the ones you don't need |
| **Startup & services** | Startup apps with advice and on/off switches; third-party services that can be set to Manual |
| **Apps & leftovers** | Installed apps by size, uninstall, and folders left behind by removed apps |
| **Updates & drivers** | Outdated apps, unsupported software, BIOS and driver age, and where to get the right version |
| **Cleanup** | Temp files, Recycle Bin, browser and build caches, emulator data, old tool versions, hibernation file |
| **Disk explorer** | Folder sizes, largest files, old files, space by type, duplicate finder |
| **Speed tune-up** | Defender exclusions, power mode, visual effects, Storage Sense, TRIM, hardware advice |
| **Similar photos** | Finds photos that look alike even if the size, name or quality differs, and shows them side by side |
| **Move folders** | Copies a big folder to another internal drive, checks every file, and leaves a link in the old place. You delete the original copy yourself, or move it back |
| **Battery & hardware** | Battery capacity over time and drain, SSD health, temperatures. SSD wear and temperature need admin rights |
| **Alerts** | Optional background checks for low disk space, high memory, long uptime, drive problems and a worn battery |
| **Activity & undo** | Everything you changed with the tool, with Undo for startup apps, services, recycled files, hibernation and Defender exclusions |

The **PDF report** button on the dashboard saves a summary to your Downloads folder, for example for a repair shop. It leaves out the service tag, user name, PC name and folder paths. It needs Microsoft Edge.

## Safety and privacy

- **Local only.** The server listens on `127.0.0.1`, and API requests need a random token created at each start, so other websites can't control it.
- **No telemetry.** Laptop Doctor doesn't upload your data. The Updates page does use the internet: it asks winget and Windows Update what is available.
- **Dell laptops:** the button for Dell's driver page includes your service tag in the link, so Dell receives it when you click. The tag is also shown on the Updates page, so hide it before sharing screenshots.
- **You stay in control.** Deleting, uninstalling and ending programs ask for confirmation first. Startup on/off switches apply right away and can be switched back.
- **Recycle Bin first.** Files and leftover folders go to the Recycle Bin. Windows may permanently delete items too large for it.
- **Moved folders:** the original is kept until you press **Delete spare copy**. If a file is in use or doesn't match, the move stops and the original stays as it was.
- **Background checks are off** until you turn them on. They add one task, "Laptop Doctor check", to Windows Task Scheduler, and it only reads and notifies.
- **Stored on your PC:** settings, the activity list and photo previews are in `%LOCALAPPDATA%\LaptopDoctor`.
- **Permanent deletion** is used for data that can be re-created, such as caches, temp files and old tool versions, and when you empty the Recycle Bin or delete a WSL distro.
- **Protected locations.** Windows and Program Files folders, drive roots and whole profile folders are refused in the Disk explorer.

Advice comes from built-in rules and can be wrong for your setup. Read each confirmation, and keep a backup of anything important.

## Suggestions and problems

Ideas are welcome:

- 💡 [**Suggest a feature**](https://github.com/abdulwaheed18/laptop-doctor/issues/new?template=suggestion.yml)
- 🐞 [**Report a problem**](https://github.com/abdulwaheed18/laptop-doctor/issues/new?template=bug.yml)

Both are also in the app's sidebar. You need a GitHub account, and issues are public, so leave out personal details.

Ideas being considered: history and trends over time, and an optional AI assistant.

## Project layout

| Path | Purpose |
|---|---|
| `server.js` | Local web server, analysis rules and actions |
| `lib/` | Photo finder, folder moves, alerts, PDF report and activity list |
| `ps/` | PowerShell helpers for system information and actions |
| `public/index.html` | The dashboard |
| `Start Laptop Doctor.cmd` | Launcher |
| `installer/` | Tray app, installer and build script |

## Licence

[MIT](LICENSE): free to use, change and share, without warranty.
