# Changelog

## 2.0.0 — Preview

- Added a hosted, Google-Sites-embeddable live Web HUD (`https://mousedistance.cloud.run`)
  with a zero-dependency Node.js HTTPS/SSE incoming data stream relay (`web/`),
  standalone single-file embed builder (`web/scripts/build-embed.mjs`), and
  Windows PowerShell 5.1 stream bridge (`deploy/Stream-MouseTrail.ps1`).
- Redesigned the dashboard, offline page, app icons, and ClickOnce landing page
  in a Cyberpunk Telemetry Matrix HUD aesthetic with five colour themes
  (Cyberpunk Matrix default, Amber Overdrive, Cryo Lab, Synthwave Violet, and
  Midnight Mint).
- Upgraded telemetry visualizations: tri-gauge cluster (poll rate, velocity with
  outer LED wings and peak marker, step distance), isometric holographic cursor
  trajectory viewport, smooth gradient waveforms, dual-axis velocity/average/|accel|
  dynamics chart, 8-way polar compass radar, tactical XY acceleration crosshair,
  segmented LED power stacks, polling reactor ring, diagnostics matrix,
  structured equation engine, and 8-band segmented spectral histogram.
- Extracted HUD styles and telemetry rendering into `hud.css` and `telemetry.js`
  and bumped the service worker shell cache to `mousetrail-shell-v2`.
- Rewrote getting-started and IIS deployment instructions as numbered steps.
- Added explicit one-process PowerShell execution-policy commands.
- Added a project-local Pester runner with deployment and packaged-app tests.
- Recorded a full run with 15 passed, 0 failed and 0 skipped.

## 1.1.0 — Preview

- Added Midnight mint, Amber terminal, Cyan lab and Violet spectrum themes.
- Added named instances with separate state, calibration and local ports.
- Added an IIS install page and ClickOnce manifests with startup update checks.
- Added PowerShell scripts for builds, publishing, dedicated IIS configuration,
  NTFS permissions and HTTPS/code-signing certificate enrollment.
- Verified HTTP and HTTPS delivery, application-pool permissions and download hashes
  against local IIS sites.

## 1.0.0 — Initial preview

- Rebuilt the cursor tracker as a self-contained .NET Windows executable.
- Added the local web dashboard, live telemetry console and equations.
- Added speed, timing, step-distance, movement and direction visualizations.
- Added a centred XY acceleration plot and activity gauge.
- Added session history, calibration, CSV export and browser installation assets.

Interactive ClickOnce install/upgrade testing and production signing remain open.
