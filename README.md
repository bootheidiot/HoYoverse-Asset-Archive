# Web Archiver & SpineWall

#### Browser extension and live wallpaper app designed to make archival of Spine animations and other assets from web events easier and more accessible.

[Disclaimers](#disclaimers) • [Features](#features) • [Installation](#installation) • [HoYoverse Asset Archive](#hoyoverse-asset-archive) • [Support](#support)

## Disclaimers

> [!WARNING]
> **Use at your own risk.** Recorded assets belong to the owners of the site they came from. This tool is for archival purposes, and users are responsible for the assets they extract with it.

> [!IMPORTANT]
> **Spine licensing.** The Spine Runtimes used by this project require each user to hold their own Spine Editor license. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

- **Not Affiliated** — This project is not connected to HoYoverse, Esoteric Software or Spine.
- **Third-Party Licenses** — This extension and desktop app use third-party libraries, each under its own license. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Browser and OS Compatibility** — This software was designed with Windows and Chrome in mind. There are currently no plans to add compatibility for other browsers or operating systems.

## Features

### Web Archiver (browser extension)

#### Recording

- **One-Click Website Recording** — Recording can be started from the extension's side panel. It records all loaded assets the page uses as you browse. Keep the side panel open while recording.
- **Deep Scan** — Turning this on also downloads every file the page's scripts link to.
- **Auto-Scroll** — Turning this on makes the page start scrolling automatically when it loads. This does not guarantee everything is captured on the first pass, and you may need to linger on certain elements for them to load in. Auto-scrolling can also be started manually with the **Scroll now** button, and stopped with **Stop scrolling**.
- **Retry & Reset** — Retry failed downloads and reset a recording.
- **Download as ZIP** — Download everything recorded, or only the selected animations. **Download everything captured** is very useful for archival. The ZIP can be reloaded into the extension at any time to view a site's assets, whether or not the site is still active.
- **Spine Detection** — Automatically detects Spine files. Skeleton (.skel / .json), atlas and textures are grouped into complete animations so they can be opened in the Spine viewer of your choice.
- **Live Feed** — A live feed of recorded assets as you browse the page.

#### Site Assets browser

- **Videos, Images and Audio tabs** — Organizes all recorded video, image and audio files into tabs with search.
- **Preview** — Click an asset for a full-size preview, and use the arrow keys to move between assets.
- **Download Selected or All** — Download all recorded assets, or just the selected ones, into organized folders.

![Side panel](previews/Sidebar.PNG)
![Site Assets browser](previews/AssetViewer.PNG)

### Spine Studio (inside the extension)

#### Import

- **Asset View** — A searchable gallery of every captured animation and image.
- **Refresh from Recorder** — Pulls in any files the recorder has found since you opened Studio.
- **Scan Folders, ZIPs and Files** — Scan a folder, ZIP or files for Spine animations and import them directly into Spine Studio.
- **Import Scene from Site** — Rebuilds the original page's layout from its own code.

#### Scene editing

- **Layers** — Add selected items to the scene as layers. Transform, show/hide, select all and lock selection.
- **Snapping** — Snaps selected layers to the frame and to other layers. Hold **Ctrl** to move freely.
- **Undo / Redo** — **Ctrl+Z** to undo, **Ctrl+Y** to redo, or use the undo and redo buttons.
- **Skins, Slots and Animations** — Pick the rig's own animation or its static pose from its extracted animation data.
- **Scale Scene** — Scale from the size the page was built at to your resolution.
- **Viewport** — Pan, zoom, or fit the scene to the viewport. The background is transparent by default and can be changed to a color.

#### The page's own effects

- **Page Timelines and Page States** — Play the page's own named timelines over the scene, scrub them, set start and end frames, loop or hold, and cut frames out. This is useful for timelines that include an intro and an outro. Cut the outro and the animation can play indefinitely, while the intro still plays once when the wallpaper starts.
- **Custom Shader and Particle System Effects** — Particle systems and shaders are read from the page's own scripts to faithfully recreate them.

#### Export

- **Export File** — Shows a preview of the exported scene or animation and lets you choose the file format, size and frame rate. Available formats: **PNG**, **PNG sequence** (.zip), **GIF**, **animated WebP**, **MP4**, transparent MOV, and **WebM** (with transparency). GIFs are capped at 50 fps due to limitations of the format. You can also export a rig's Spine files or images as a .zip.
- **Bulk Export** — Export selected animations to your chosen formats in one go.
- **Export to Desktop App** — Sends the scene to SpineWall as a live wallpaper, or saves a `.spinewall` file with **Shift-click**. If SpineWall isn't running, Studio starts it for you (once it has been run at least once) or prompts you to download it from this repository. This is useful for animations that have no native loop point and need to run as Spine animations indefinitely to play as a looping wallpaper.

> A **`.spinewall`** file is a single file holding an exported scene that SpineWall can play.

![Spine Studio](previews/SpineStudio.PNG)

### SpineWall (desktop app)

#### Wallpapers

- **Live Spine Wallpapers** — Plays exported scenes and `.spinewall` files as animated wallpapers. For scenes with an intro in the timeline, there is an option to turn the intro on or off.
- **Video & GIF Wallpapers** — SpineWall does not conflict with programs like Lively or Wallpaper Engine, so those can still be used alongside it. For a cleaner setup, SpineWall also plays video and GIF wallpapers, so you can use one program for all your live wallpapers if you prefer.
- **Drag and Drop Import** — Drag and drop files or whole folders to import wallpapers. Video wallpapers are not moved or copied into SpineWall. They stay in their original location and are read from there.

#### Monitors and performance

- **Per-Monitor Wallpapers** — A different wallpaper on each monitor, or one on all.
- **Per-Monitor Settings** — Frame rate, render scale and fit (fill / fit / stretch), which can be copied to the other monitors.
- **Smart Pausing** — Pause a monitor when a full-screen app or game covers it, and optionally when running on battery power.
- **GPU Priority** — Recommended to be set to high in order to keep the wallpaper smooth while a game or app is using the GPU. Lowering it or turning it off can help if it causes performance issues.

#### Convenience

- **Tray Icon** — When closed, SpineWall stays in the system tray. Click its icon to reopen the app and change settings or wallpapers.
- **Start with Windows** — Option to start automatically with Windows, plus an option to hold off playing intros until Windows sign-in so you can watch them as you log in.
- **One-Click Handoff from Studio** — On first setup, SpineWall asks before accepting wallpapers from the extension. It only listens on your own computer.

#### HoYoverse Asset Archive tab

- **Browse and Fetch** — Fetches wallpapers already uploaded to the [HoYoverse Asset Archive](#hoyoverse-asset-archive) for easy installation of animated wallpapers.

![SpineWall manager window](previews/ManagerWindow.PNG)

## Installation

> **Requirements**
>
> - Windows 10 or 11
> - Google Chrome, or another Chromium-based browser such as Edge or Brave. Only Google Chrome has been tested. Performance and compatibility on other Chromium-based browsers have not been verified.
> - Microsoft Edge WebView2 Runtime for SpineWall (already installed on most up-to-date Windows systems).

### **Web Archiver** (browser extension)

1. Download the **Web Archiver** `.zip` from the [latest release](https://github.com/bootheidiot/Web-Archiver-and-Spinewall/releases/latest) and extract it somewhere permanent. Chrome loads the extension from that folder, so moving or deleting it will break the extension.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the extracted folder (the one containing `manifest.json`).
4. Click the extension's icon to open the side panel, and optionally pin it for easier access.

> **Notes**
>
> - Chrome may show a "Disable developer mode extensions" warning when it starts. You can safely dismiss it.
> - There is no auto-update. To update, download the new zip, replace the extension folder's contents and click the reload button on the extension's card in `chrome://extensions`.
> - **Uninstalling the extension deletes its stored recordings.** Use **Download everything captured (.zip)** first if you want to keep them.

### **SpineWall** (desktop app, Windows only)

1. Download the **SpineWall** `.zip` from the [latest release](https://github.com/bootheidiot/Web-Archiver-and-Spinewall/releases/latest).
2. Extract it to a folder of your choice.
3. Run `SpineWall.exe`. Look for its icon in the system tray.
4. On first run, look through the settings and adjust things to your liking.

>Windows SmartScreen or your antivirus may warn about the app because it is unsigned. If you'd rather not run a prebuilt file, you can [build it from source](#from-source).

### **Connecting the two**

1. Run SpineWall at least once. This lets Spine Studio start it for you automatically in the future. For your first export, keep SpineWall running so you can approve the connection.
2. In Spine Studio, open a scene and click **Export to desktop app**.
3. SpineWall will ask whether to allow the extension to send wallpapers. Allow it and setup is complete for all future wallpapers. You can manage this connection in SpineWall's settings.

### **From source**

- **Extension:** load the `extension` folder with **Load unpacked** on the Chrome extensions page.
- **Desktop app:** needs [Python](https://www.python.org/downloads/) 3.10+.
  - Run `desktop\install.bat` to install and start SpineWall from source.
  - Run `desktop\build_exe.bat` to build `dist\SpineWall\SpineWall.exe`. It installs what it needs first.

### **Quick start**

1. Open a page, click the extension's icon and press **Start recording**. Browse the page, and keep the side panel open.
2. Open **Spine Studio** from the side panel. Pick your animations or use **Import Scene from Site**, and adjust the scene.
3. Export to an image or video format, or click **Export to desktop app** to use it as a live wallpaper in SpineWall.

## HoYoverse Asset Archive

The HoYoverse Asset Archive is a project I created and host on [archive.org](https://archive.org/details/@bootheidiot). It contains several animated wallpapers and assets from HoYo games and is being continually expanded and updated. My hope is that this tool makes grabbing the art from these web events more accessible and leads to better archival of them in general.

### Contributing

Unfortunately so many of these events are limited time and the stunning art that goes with them is just lost to time when those events end. If you'd like to contribute to the archive and help with the preservation of this art you can visit the [HoYoverse Asset Archive website](https://bootheidiot.github.io/HoYoverse-Asset-Archive/index.html) to contribute or join the [Community Discord](https://discord.com/invite/TNT9B9VtP5) if you have any questions. Any contribution no matter how small is greatly appreciated.

### Using it in SpineWall

As noted above you can open the **HoYoverse Asset Archive** tab in SpineWall to access posts from the archive and automatically fetch animated wallpapers to use in SpineWall.

## Support

Questions, bug reports or ideas? Join the [Community Discord](https://discord.com/invite/TNT9B9VtP5) or open an [issue](https://github.com/bootheidiot/Web-Archiver-and-Spinewall/issues).
