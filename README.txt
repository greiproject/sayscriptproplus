SayScript Pro+ (Electron) - Build version 2.12.13
=====================================================================
SayScript Pro is a product of Grei Project. Terms of use: LICENSE.txt (shown in the installer, on first start, and in About).
Questions or permissions: grei.project2026@gmail.com - +63 945 415 2186

This is SayScript as a standalone Windows program with its own window. It no longer needs
Microsoft Edge, Chrome or Python: the window engine is built in.

GET THE INSTALLER (one time, needs internet)
  Option 1: double-click "Build Windows Installer.bat". It installs Node.js if needed,
            then creates  dist\SayScript-Pro-Plus-Setup.exe
  Option 2: upload this folder to a GitHub repository, open Actions >
            "Build Windows installer" > Run workflow, and download SayScript-Pro-Plus-Setup.
  Then run SayScript-Pro-Plus-Setup.exe on any Windows 10/11 PC (no other software needed).

TRIAL AND LICENSE KEYS (version 2.12.0)
  * SayScript runs fully for 15 days from its first start. When the days run out it asks for a license key.
  * You make keys with SayScript-KeyMaker.html (open it in Chrome or Edge, fill in the customer, press "Create license key").
    KEEP THAT FILE PRIVATE: it holds your signing key. It is not in the project folder or the installer. Never upload it to GitHub.
  * Optional "Machine code": the customer opens Help > License... and copies the machine code to you. A key made with it works only on that PC.
    Leave it empty and the key works on any PC (the customer could share it).
  * Optional "Valid until": for yearly or monthly licenses. Leave it empty for a lifetime key.
  * Updates (Help > Check for Updates and the automatic checks) work only on licensed copies. Trial and expired copies are asked for a key.
  * The public half of the signing key is license-public.pem in this folder. It is safe to publish.
  * Honest limits: this works offline, so a very determined person who edits the program files can remove the check, and a key cannot be
    switched off remotely once given out. Keys with "Valid until" are the way to limit time. For a hard lock you would need an online
    activation server.

PUBLISH AN UPDATE (Help > Check for Updates)
  SayScript asks one web address whether a newer version exists. You set that address once, then publish each new version there.

  ONE-TIME SETUP
    1. Decide where the installer will be hosted. Easiest: a PUBLIC GitHub repository (free). Release downloads there are public,
       so do not use a private repository, and do not put anything secret in the installer.
    2. Open update-config.json and set "url". For GitHub use:
         https://github.com/YOUR-NAME/YOUR-REPO/releases/latest/download
       Any other web folder also works (your own site, Cloudflare R2, ...): it only has to serve the three files listed below.
    3. Build the installer, install it on your PC and send it to your users. This first install is by hand.

  EVERY TIME YOU MAKE AN UPDATE
    1. Raise "version" in package.json (for example 2.11.18 -> 2.11.19). It must be higher than the installed version.
    2. Build:  "Build Windows Installer.bat"  (or GitHub: push a tag named v2.11.19 and the workflow builds AND publishes the release).
    3. Upload these three files from the "dist" folder to the update address (GitHub: attach them to a new Release tagged v2.11.19):
         latest.yml
         SayScript-Pro-Plus-Setup.exe
         SayScript-Pro-Plus-Setup.exe.blockmap
       Upload latest.yml last. It is the file the app reads to decide whether an update exists.
    4. On any installed copy: Help > Check for Updates... (or just wait: it checks when SayScript starts).

  NOTES
    * If "url" is empty the menu still works but says no update address is set.
    * A new build is not signed with a code-signing certificate, so Windows SmartScreen may warn the first time. That is separate from updates.
    * Never delete the old release/files while people still use an older version; just publish the new ones.

TRY IT WITHOUT INSTALLING
  Double-click "Run Without Installing.bat".


VERSION 2.8.0 - GOOGLE SIGN-IN AND AUTO-SAVE TO GOOGLE DRIVE
  * New "Google Drive" panel on the Transcribe tab. Click "Sign in with Google"; your normal browser opens Google's page.
  * Auto-save to Google Drive: when a transcription finishes, the text is saved to a "SayScript Transcripts" folder in your Drive.
  * Also save when I edit the text: while this is ticked, corrections you type are uploaded a couple of seconds later, updating the
    same Drive file (no duplicates). Untick it to keep edits local and press "Save to Drive now" when you are ready.
  * Untick "Auto-save to Google Drive" to stop all automatic uploads. "Save to Drive now" still works.
  * Save as: Google Doc, .txt, .srt or .vtt. Only the transcript TEXT is uploaded, never the audio or video.
  * Privacy: SayScript asks only for the "drive.file" permission, so it can see and change only files it created itself, not the rest of
    your Drive. The sign-in is kept encrypted by Windows and is deleted when you press Sign out.

  ONE-TIME SETUP (Google requires a free "client ID" for any app that signs in):
    1. Go to console.cloud.google.com and create a project.
    2. Enable the "Google Drive API" for it.
    3. Open Google Auth Platform, choose External, and add your Google address as a test user (or publish the app).
    4. Under Clients, create a client of type "Desktop app" and copy the Client ID and Client secret.
    5. In SayScript, click "Sign in with Google" (or "Google setup..."), paste them in and press "Save and sign in".
  If you distribute SayScript to other people, put your Client ID and secret in google-oauth.json before building the installer;
  then they only press "Sign in with Google". (A Desktop-app client secret is not confidential, per Google's own guidance.)
  Note: while the Google project is in "Testing" mode, Google signs people out after 7 days and allows only listed test users.
  Publishing the project ("In production") removes that limit; the drive.file permission does not need Google's security review.


VERSION 2.9.0 - OFFLINE AUTO-SAVE AND DRIVE UPLOAD QUEUE
  * "Keep a copy on this computer": the transcript is saved to a folder (default: Documents\SayScript Transcripts) when it finishes
    and about a second after every edit. It needs no internet and no Google account. Change the folder with "Change folder...".
    A new transcript never overwrites an older file with the same name (interview.txt, interview (2).txt, ...).
  * NO GOOGLE SETUP NEEDED OPTION: install "Google Drive for Desktop" from Google, then choose a folder inside your Drive (for example
    G:\My Drive\Transcripts) with "Change folder...". Google's own program uploads the copies whenever the internet works.
  * If the internet is down while signed in to Google, the Drive upload waits and is sent automatically when the connection returns
    (the newest text is uploaded, to the same Drive file). The local copy is already safe meanwhile.
  * Signing in the first time needs internet. After that, saving works offline.


VERSION 2.1 - CUSTOM BEZIER KEYFRAME CURVES
  * Picture keyframes now support a Custom Bezier interpolation mode.
  * Set X1, Y1, X2 and Y2 control points on the selected keyframe to shape the motion curve.
  * X controls are constrained to 0-1; Y controls allow -2 to 2 for overshoot effects.
  * Curve data is stored with the picture keyframe in the project file.


VERSION 2.2 - BRANDING AND EXPORT MENU UPDATE
  * Replaced the previous logo in the application interface with SayScript branding.
  * Moved video output and saving controls from the Inspector panel into the top Export video menu.
  * Fixed the Export video dropdown closing when interacting with quality, aspect ratio and export-range controls.
  * Made the export menu scrollable so all output settings remain accessible on smaller screens.

WHAT IT DOES
  * Resizable panes: drag the thin line between panes (sidebar, Video Editor panels and timeline height, Options panel) to
    resize them. Double-click a line to reset it. Your sizes are remembered.
  * Transcribe tab: audio/video to text (with translation into English), online video links (YouTube, Facebook,
    TikTok, X, Vimeo and 1000+ sites). "Get audio" fetches just the sound; "Get video" downloads the
    video itself (choose Best, 4K, Full HD, HD or SD), saves it to your Downloads folder and loads it for transcribing.
  * SayScript project files (.sayproj) save and restore the timeline, clips, keyframes, imported audio and pictures, source video, subtitles, and editor settings. The app asks whether to save, discard or cancel when you close with unsaved project changes.
  * Text to speech tab.
  * Video Editor tab: DaVinci-style workspace with timeline, subtitle editing, video clips you can
    drag, trim, split and delete, an audio track (add music or voice-over, split it, set its volume,
    or detach the sound of a video clip), word-by-word effects, and saving the finished video. When saving you can choose the quality (4K, Full HD, HD, SD or the original) and the aspect ratio (16:9 landscape, 9:16 portrait, 1:1 square, 4:5, 3:4, 4:3, 21:9, or the original). If the shape differs from the video you can fit it with black bars or fill the frame (crops the edges).
    Gaps between clips are saved as black picture and silence.
    Media bin and pictures (new in 1.3): the "Media" box at the top left holds the pictures, photos, graphics (PNG, JPG, GIF, WEBP,
    BMP, SVG) and audio files you import. Click "Import pictures / audio...", or drop files on the box. Drag a tile onto the
    timeline (a dashed outline shows where it will land and it sticks to the playhead and to other clips), drop it on the viewer,
    or double-click it to add it at the playhead. Pictures go on the new Pictures track (above Video), audio on the Audio track.
    A picture shows for 5 seconds; drag its edges to make it longer or shorter, drag it to move it, S splits it, Delete removes it.
    Pictures can overlap: the one in the higher row is on top. Picture clips now have blend modes and keyframes for opacity, size, and position. Set a keyframe at the playhead, change the property later, then set another; values interpolate between points. Click a picture in the viewer to move it, drag a corner to resize it
    or turn the mouse wheel; the Inspector has Size, Left/right, Up/down, Opacity, "Shown for" and Fit / Fill screen buttons.
    "Add picture..." (or the P key) picks pictures from your computer and places them at the playhead. Pictures are saved into the
    video exactly as shown in the preview, over the video and under the subtitles. Animated GIFs are saved as a still picture.
    Pictures that run past the end of the video are cut off at the end of the video.
    Fixed in 1.4: dragging a tile from Media onto the timeline now works reliably. The tile follows the mouse, the dashed outline
    shows where it will land, the page scrolls by itself near the top/bottom edge (and the timeline near its left/right edge) so every
    lane can be reached, and Esc cancels the drag. Dropping on the viewer still adds a picture at the playhead.
    Pictures can now be added to the timeline (+ button, double-click or drag) before a video is open; they show in the viewer and are
    saved once a video is open.
    Saving with the graphics card (new in 1.4): in "Save the video", "Save with" is Automatic by default. SayScript tests the
    graphics card's video encoder (NVIDIA NVENC, AMD AMF or Intel Quick Sync) and uses it, and also lets the card decode the source
    video. If the card or its driver cannot do the job, saving continues with the processor by itself. Choose "Processor (CPU)" to force
    the processor. The preview and the app window are drawn by the graphics card too. Subtitle burn-in, scaling and picture overlays
    are still calculated by the processor, but the heavy part (encoding the video) runs on the card.
    Preview shape: under the viewer you can change the aspect ratio of the live preview (16:9, 9:16, 1:1, 4:5, 3:4, 4:3, 21:9)
    and choose to fit the picture with black bars or fill the frame. Subtitles are placed for that shape, and saving uses the same shape.
    Basic video adjustments: brightness, contrast and saturation controls in the Inspector. Audio clips support adjustable fade in/out and volume keyframes. Subtitle style: font, bold/italic, size, colours, outline, shadow, background box, and effects
    (word by word, highlight, word pop, typewriter, fade, pop, slide, blur). They are saved into the video.
    Move and resize in the viewer: click the picture to select it (a frame with corner handles appears), drag it to move it,
    drag a corner to resize it, or turn the mouse wheel to scale it. The Inspector has Size / Left-right / Up-down boxes and a
    Reset picture button. Click the subtitle text in the viewer and drag it anywhere on the screen (the Position box then says
    "Custom"; "Reset subtitle position" puts it back at the bottom). Dragging snaps to the centre lines; hold Alt to turn that off.
    Both are saved into the video exactly as shown in the preview (the subtitle place is used when subtitles are burned into the
    picture). Undo/redo covers these moves. Press Esc or click empty space to unselect.
    Type on the picture: double-click the subtitle (or press Enter while it is selected) and type straight on the screen; Esc or
    a click elsewhere finishes. The "T Text" button (or the T key) adds a new text line at the playhead and lets you type it
    right away. Text lines are subtitle lines, so they share the subtitle style and place. Click any blank part of the screen to unselect.
    Colours and highlights: double-click the subtitle on the picture to type on it. The word under the pointer is selected
    (Ctrl+A selects everything) and a small bar appears above the subtitle: click a colour (or the colour box) to paint the
    selected words, "Highlight" (star) marks them as important, and "Line" sets the colour of the whole subtitle. The same
    controls are in the Inspector under "Text colour & highlight" and work on words selected in the subtitle text boxes.
    "Pick key words" chooses the important words of a subtitle for you. In Subtitle style, "Highlight colour" and
    "Highlight look" (marker behind the word, or coloured text) set how marked words look, and the effect
    "Highlight important words" lights the marked words up as they are spoken (if none are marked it picks them itself).
    Colours and highlights are saved into the video like everything else; a .srt file gets <font color> tags.
    Keys menu: the "Keys" button (bottom left, and under the viewer), or the ? key, lists every shortcut and mouse tip.
    Selecting several clips: Ctrl+click or Shift+click adds or removes a clip; Shift+drag on empty timeline
    space draws a box (Ctrl+drag draws a new box and replaces the selection); the Select buttons pick
    All / Video / Audio / Subtitles / None, and Ctrl+A selects everything, Esc clears. With several clips selected you can
    drag them together, delete, split at the playhead, mute (video) or change the volume (audio) all at once.
    Undo/redo and keyboard shortcuts: Space play/pause, S split the selected clip, Delete remove it,
    Ctrl+Z undo, Ctrl+Y (or Ctrl+Shift+Z) redo, Left/Right move the playhead (Shift = 1 second),
    Home/End, A add audio, D detach audio, M mute clip, F fullscreen preview (Esc to leave), N new subtitle line, + / - zoom.
    Save only part of the timeline (In / Out, new in 1.5): press I to set the In point and O to set the Out point at the
    playhead (or use the Range buttons; drag the blue flags on the ruler to fine-tune, X clears). "From selection" uses the
    start and end of the selected clips and Shift+Space plays just that part. In Save the video, "What to save" then offers
    "Only between In and Out". The saved file starts at In, keeps the video, pictures, audio and subtitles of that part, and
    is named ...-clip.mp4. The names column of the timeline can be made wider or narrower by dragging its right edge
    (double-click to reset). Pictures now show on a black frame even before a video is opened, and a project with only
    pictures and/or sound can be saved. Any video clip can be deleted, including the only one.
  * Models, the speech engine and the video downloader are saved on your PC (in
    %AppData%\SayScript\data), so transcribing works offline after the first download.
  * The video downloader (yt-dlp) is fetched on first start. If an online video stops working,
    click "Update downloader" next to "Get audio".
  * Your files are processed on your computer. The helper only listens on 127.0.0.1.
  * Only download videos you have the right to use.


VERSION 1.9 - KEYFRAME EXPANSION
Picture clips now support keyframed rotation, brightness, contrast and saturation in addition to opacity, size and X/Y position. Keyframes interpolate over time, appear as timeline markers, and are included in project save/load and video export. Audio volume keyframes remain supported.


SAYSCRIPT 2.0 - KEYFRAME WORKSPACE UPDATE
========================================

This update builds on the v1.9 project and adds a clearer picture-animation workflow:

- Dedicated property track list for picture animation: Opacity, Scale, Position X, Position Y, Rotation, Brightness, Contrast and Saturation.
- Each track lists its keyframes as time buttons. Select a keyframe to jump the playhead to its exact time.
- Per-keyframe outgoing interpolation presets: Linear, Ease In, Ease Out and Ease In-Out.
- Existing keyframe values and animation data remain part of the saved project state.
- The existing timeline diamond markers remain available for quick keyframe navigation.

NOTE ON SCOPE
-------------
The interpolation and property-track controls in this release apply to picture clips. Video-clip transform animation, subtitle/text animation, editable custom Bezier handles, and adjustment layers are not yet implemented in this build. The existing video transform and video adjustment controls remain as before.

To run the Electron app, use the included Run Without Installing.bat or install dependencies and run: npm start
To build the Windows installer: npm run dist

Photo Studio updates in 2.11.3:
- Move tool (V) selects and moves canvas objects; resize and rotate using selection handles.
- Bézier Path tool (P): click to add anchors, drag to create direction handles, close by clicking the first anchor, double-click or press Enter to finish, and drag anchors/handles to edit selected vector paths.
- Canva-compatible SVG export embeds raster images and keeps supported text, shapes and paths as vector SVG elements. Import SVG into Canva as a graphic; Canva may treat the imported SVG as one grouped graphic rather than separate editable design layers.
- Native .saydesign save/open remains available for fully editable SayScript projects.


Photo Studio updates in 2.11.4:
- Added separate Properties and Layers tabs in the right-side panel.
- Added New Layer, which creates an empty editable text layer and opens its text properties.
- Added Copy Layer and Delete Layer actions.
- Added a live layer count and selected-layer status; visibility and lock toggles remain available beside each layer.
- Layers are saved and restored with the existing .saydesign project format.


Photo Studio updates in 2.11.17:
- Fixed: the Brush tool showed the Move tool's cursor (arrow / four-way arrows) as soon as the mouse moved. It keeps the crosshair now.

Photo Studio updates in 2.11.16:
- The text settings (words, font, size, bold / italic, alignment, colours, outline, line gap) now have their own Text tab
  (the "T" tab at the top of the side panel, between Properties and Layers). See CHANGELOG-v2.11.16.txt.

Photo Studio updates in 2.11.15:
- Group objects: select two or more, then press Group in the Arrange section (or Ctrl+G). Ungroup with Ctrl+Shift+G.
  A group moves, scales, rotates, aligns, flips and copies as one. Double-click a group to pick one object inside it.
- Drop shadow, outer glow and layer stroke each have an Opacity slider. See CHANGELOG-v2.11.15.txt.

Photo Studio updates in 2.11.14:
- Artboards: one canvas can hold several pages. Properties tab > Artboards > "+ Add artboard". Click an artboard's name on the canvas to select it, drag the name to move the artboard with everything on it.
- Save as PDF: one PDF page per artboard (Artboards > Save as PDF, or choose PDF next to Export). PNG / JPG / WEBP / SVG export saves the selected artboard.
- Artboards are stored in the .saydesign project file. See CHANGELOG-v2.11.14.txt.


REQUEST-A-KEY FORM (version 2.12.6)
  "Request a key" and Help > Q&A > "Ask the developer" open a form (name, email, message). It posts to the web address in request-config.json.
  Leave "url" empty and the form opens the user's own email app instead (addressed to grei.project2026@gmail.com).
  To receive requests directly in your inbox, set up the free Google Apps Script described in "Request-a-key setup guide.txt" and paste its web app address into request-config.json before building.

VERSION 2.12.8 - USER MANUAL
  * Help > User manual (or press F1) opens a searchable manual covering every tab. The text lives in SayScript.html (dialog "manualBox").
  * index.html in the project folder is the download web page (GitHub Pages). Its version number updates itself when you build.
    It is not packed into the installer. To publish it: repository Settings > Pages > Deploy from a branch > main, folder / (root).
