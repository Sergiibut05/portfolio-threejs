/*
 * Inline SVG icon set for the game UI. Hand-drawn, rounded, pastel — matches
 * the Animal Crossing / Wii Sports look. Each export is an SVG string meant to
 * be dropped into a `.fz-card-icon` / `.fz-icon` container via innerHTML.
 *
 * No emojis: these render identically across platforms and read as real icons.
 */

// Every icon below is drawn in the sticker style of the HUD row (Petit
// Planet's look): a flat fill in its own colour, a lighter top half (a white
// wash, not a gradient -- gradients need ids, and the same icon shown twice,
// or once inside a hidden dialog, can lose its fill to an id clash), an
// outline in a darker shade of the same hue, and a white gloss stroke.
// Fixed colours, not currentColor: they read the same on white cards, on the
// green active pills and over the scene.
const SPARK = (x, y, s = 1) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0-4.6l1.2 3.4 3.4 1.2-3.4 1.2L0 4.6l-1.2-3.4L-4.6 0l3.4-1.2z" fill="#fff4a8" stroke="#d99a2b" stroke-width="0.9" stroke-linejoin="round"/>`

// Download — the CV, in the computer's Experience tab: a page with a coral
// "down" badge on it.
export const iconDownload = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M12 5h15l10 10v25a3 3 0 0 1-3 3H12a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Z" fill="#fffaf0" stroke="#5b6b8a" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M27 5v8a2 2 0 0 0 2 2h8" fill="#e6ecf7" stroke="#5b6b8a" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M14 18h9M14 23.5h11M14 29h6" stroke="#b5c1d8" stroke-width="2.4" stroke-linecap="round"/>
  <circle cx="33" cy="34" r="9.5" fill="#ff8a7a" stroke="#b8423f" stroke-width="2.4"/>
  <path d="M33 29v9m0 0 3.6-3.6M33 38l-3.6-3.6" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M26.6 30.6a7 7 0 0 1 3.4-3.4" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" opacity="0.8"/>
</svg>`

// Trophy — competitive mode.
export const iconTrophy = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M15 11H9.5a5.5 5.5 0 0 0 6.5 9.6M33 11h5.5A5.5 5.5 0 0 1 32 20.6" stroke="#c98a12" stroke-width="3" stroke-linecap="round" fill="none"/>
  <path d="M13 6h22v9.5a11 11 0 0 1-22 0V6Z" fill="#ffd24d" stroke="#c98a12" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="M13.6 6.6h20.8v5.6H13.6Z" fill="#ffffff" opacity="0.32"/>
  <path d="M17.4 10v5.4a6.6 6.6 0 0 0 2.4 5" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
  <path d="m24 9.6 1.5 3 3.3.5-2.4 2.3.6 3.3-3-1.6-3 1.6.6-3.3-2.4-2.3 3.3-.5Z" fill="#fff6c8"/>
  <path d="M21 26.4h6l1 6h-8Z" fill="#ffd24d" stroke="#c98a12" stroke-width="2.4" stroke-linejoin="round"/>
  <rect x="14.5" y="32.4" width="19" height="8.6" rx="2.2" fill="#a7744a" stroke="#6e4524" stroke-width="2.4"/>
  <path d="M19.5 36.7h9" stroke="#ffd24d" stroke-width="2.2" stroke-linecap="round"/>
</svg>`

// Bullseye target — free/practice mode.
export const iconTarget = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <circle cx="24" cy="24" r="19.5" fill="#ff8a7a" stroke="#b8423f" stroke-width="2.6"/>
  <circle cx="24" cy="24" r="13.6" fill="#ffffff"/>
  <circle cx="24" cy="24" r="8" fill="#ff8a7a"/>
  <circle cx="24" cy="24" r="3.2" fill="#ffd24d" stroke="#c98a12" stroke-width="1.6"/>
  <circle cx="24" cy="24" r="13.6" stroke="#b8423f" stroke-width="1.4" opacity="0.5"/>
  <path d="M10.6 17.4a14.6 14.6 0 0 1 6.8-6.8" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" opacity="0.9"/>
</svg>`

// Beach ball — the beach volley activity mark (world emblem + HUD).
export const iconBeachBall = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <circle cx="24" cy="24" r="19" fill="#fdfdfb"/>
  <path d="M24 5a19 19 0 0 1 0 38Z" fill="#ff8a6b"/>
  <path d="M24 5a19 19 0 0 0-16.2 9.1c6 2.4 11.4 3.6 16.2 3.6s10.2-1.2 16.2-3.6A19 19 0 0 0 24 5Z" fill="#5ec7f0"/>
  <path d="M24 43a19 19 0 0 0 16.2-9.1c-6-2.4-11.4-3.6-16.2-3.6s-10.2 1.2-16.2 3.6A19 19 0 0 0 24 43Z" fill="#ffd84d"/>
  <path d="M24 5c-5.5 5.7-8.3 12-8.3 19S18.5 37.3 24 43M24 5c5.5 5.7 8.3 12 8.3 19S29.5 37.3 24 43" stroke="#2f6f8a" stroke-width="2.2" fill="none"/>
  <circle cx="24" cy="24" r="19" stroke="#2f6f8a" stroke-width="2.6" fill="none"/>
  <path d="M11.2 15.6a15 15 0 0 1 6-6" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" opacity="0.95"/>
</svg>`

// Medal — competitive mode (distinct from the frisbee's trophy).
export const iconMedal = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M13 4h8l6 15h-8Z" fill="#7ea2ff" stroke="#3f5fc0" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M35 4h-8l-6 15h8Z" fill="#ff8a7a" stroke="#b8423f" stroke-width="2.4" stroke-linejoin="round"/>
  <circle cx="24" cy="30.5" r="13" fill="#ffd24d" stroke="#c98a12" stroke-width="2.6"/>
  <circle cx="24" cy="30.5" r="8.4" stroke="#c98a12" stroke-width="1.6" opacity="0.55"/>
  <path d="m24 24.4 1.9 3.9 4.3.6-3.1 3 .7 4.3-3.8-2-3.8 2 .7-4.3-3.1-3 4.3-.6Z" fill="#fff6c8"/>
  <path d="M14.4 26.4a10 10 0 0 1 4.6-4.6" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
</svg>`

// Infinity — endless free play.
export const iconInfinity = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M24 24c3.5-5.2 6.4-7.8 10.2-7.8a7.8 7.8 0 0 1 0 15.6C30.4 31.8 27.5 29.2 24 24Zm0 0c-3.5 5.2-6.4 7.8-10.2 7.8a7.8 7.8 0 0 1 0-15.6C17.6 16.2 20.5 18.8 24 24Z"
        fill="#9fe0bf" stroke="#2f855c" stroke-width="2.8" stroke-linejoin="round"/>
  <path d="M10 22.4a4.6 4.6 0 0 1 3.6-3.4M31.4 19.4a4.6 4.6 0 0 1 4.4.6" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
  ${SPARK(41, 10, 0.9)}
</svg>`

// Frisbee disc — HUD round header.
export const iconDisc = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <ellipse cx="24" cy="27.5" rx="18" ry="8" fill="#e5615c" stroke="#a8323a" stroke-width="2.4"/>
  <ellipse cx="24" cy="23.5" rx="18" ry="8" fill="#ff8a7a" stroke="#a8323a" stroke-width="2.4"/>
  <ellipse cx="24" cy="23.5" rx="9" ry="3.6" fill="#ffb3a8" stroke="#a8323a" stroke-width="1.6"/>
  <path d="M11.4 20.6a17 6 0 0 1 8.4-3.6" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
</svg>`

// Exit door with arrow -- kept for anything still on the old glyph; the HUD
// uses artExit below.
export const iconExit = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M27 8H13a2.5 2.5 0 0 0-2.5 2.5v27A2.5 2.5 0 0 0 13 40h14" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M21 24h17" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
  <path d="M31 17l7 7-7 7" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`

// Question mark -- kept likewise; the HUD uses artHelp below.
export const iconHelp = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M18.5 19a5.5 5.5 0 0 1 10.8 1.5c0 3.5-4.8 4-4.8 7.5" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" fill="none"/>
  <circle cx="24" cy="34.5" r="2.3" fill="currentColor"/>
</svg>`

// Scenery — high visual quality: a framed little landscape.
export const iconScenery = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <rect x="5" y="8" width="38" height="32" rx="5" fill="#bfe7fb" stroke="#3f7fa8" stroke-width="2.6"/>
  <circle cx="33.5" cy="17" r="4.4" fill="#ffd24d" stroke="#c98a12" stroke-width="1.8"/>
  <path d="M6.3 34 17 21.5l8 9 5-5.4 11.7 12.6V35a3.7 3.7 0 0 1-3.7 3.7H10A3.7 3.7 0 0 1 6.3 35Z" fill="#7fd29a" stroke="#2f855c" stroke-width="2.2" stroke-linejoin="round"/>
  <path d="M14.2 24.8 17 21.5l2.9 3.3Z" fill="#ffffff"/>
  <path d="M9.4 13.2a4 4 0 0 1 3-2" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
</svg>`

// Keyboard — a cream board with a few coloured keys.
export const iconKeyboard = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <rect x="4" y="13" width="40" height="23" rx="5" fill="#fff6df" stroke="#5b6b8a" stroke-width="2.4"/>
  <path d="M7 16.6h34" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
  <g stroke="#5b6b8a" stroke-width="1.4">
    <rect x="9" y="19.5" width="5" height="4.4" rx="1.3" fill="#ff8a7a"/><rect x="16.2" y="19.5" width="5" height="4.4" rx="1.3" fill="#ffffff"/>
    <rect x="23.4" y="19.5" width="5" height="4.4" rx="1.3" fill="#9fe0bf"/><rect x="30.6" y="19.5" width="5" height="4.4" rx="1.3" fill="#ffffff"/>
    <rect x="9" y="26.6" width="5" height="4.4" rx="1.3" fill="#ffffff"/><rect x="16.2" y="26.6" width="15.6" height="4.4" rx="1.3" fill="#a9c2ff"/>
    <rect x="34" y="26.6" width="5" height="4.4" rx="1.3" fill="#ffd24d"/>
  </g>
</svg>`

// Gamepad — a lavender pad with coloured buttons.
export const iconGamepad = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M15.5 15h17c5 0 8.2 3.4 9.2 9l1.1 6c.8 4.2-3.3 7-6.6 4.9L31.4 32H16.6l-4.8 2.9c-3.3 2.1-7.4-.7-6.6-4.9l1.1-6c1-5.6 4.2-9 9.2-9Z" fill="#b9b3f2" stroke="#5a4a9a" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M12.4 20.4a6 6 0 0 1 4-2.6" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
  <path d="M13 25.5h7M16.5 22v7" stroke="#5a4a9a" stroke-width="2.8" stroke-linecap="round"/>
  <circle cx="31" cy="23.4" r="2.3" fill="#ff8a7a" stroke="#5a4a9a" stroke-width="1.4"/>
  <circle cx="35.6" cy="27.6" r="2.3" fill="#9fe0bf" stroke="#5a4a9a" stroke-width="1.4"/>
</svg>`

// Phone — the screen shows a little island.
export const iconMobile = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <rect x="14" y="5" width="20" height="38" rx="5" fill="#ffffff" stroke="#5b6b8a" stroke-width="2.4"/>
  <rect x="17" y="10" width="14" height="25" rx="2" fill="#bfe7fb"/>
  <path d="M17 28c3-2.6 6.4-2.8 9.4-1 1.6 1 3.2 1.2 4.6.6V33a2 2 0 0 1-2 2H19a2 2 0 0 1-2-2Z" fill="#7fd29a"/>
  <circle cx="27.5" cy="15.5" r="2.2" fill="#ffd24d"/>
  <circle cx="24" cy="39" r="1.7" fill="#5b6b8a"/>
  <path d="M16.8 8.4h3" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round"/>
</svg>`

// Bolt — light/performance.
export const iconBolt = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M29 4 11 27h9.5L17 44l19-24H26Z" fill="#ffd24d" stroke="#c98a12" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="M26.4 9.4 16.6 22" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
  ${SPARK(39, 9, 0.9)}
</svg>`

// ─── Tutorial step icons ─────────────────────────────────────────────────

// Aim — crosshair.
export const iconAim = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M24 5v8M24 35v8M5 24h8M35 24h8" stroke="#2f855c" stroke-width="3.4" stroke-linecap="round"/>
  <circle cx="24" cy="24" r="12" fill="#c8f0dc" stroke="#2f855c" stroke-width="2.8"/>
  <circle cx="24" cy="24" r="4.2" fill="#ff8a7a" stroke="#b8423f" stroke-width="1.8"/>
  <path d="M15.4 20.4a9 9 0 0 1 5-5" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
</svg>`

// Curve — a banking arrow, drawn as a solid ribbon.
export const iconCurve = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M9 38c0-17 9.4-25.6 22-26.4" stroke="#3f5fc0" stroke-width="8.4" stroke-linecap="round"/>
  <path d="M9 38c0-17 9.4-25.6 22-26.4" stroke="#8fb0ff" stroke-width="4.2" stroke-linecap="round"/>
  <path d="M27 4.6 41 11.4l-11.4 9.4Z" fill="#8fb0ff" stroke="#3f5fc0" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M12.6 30c.6-5 2.4-9 5-12" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" opacity="0.9"/>
</svg>`

// Power — a charge bar with a sweet-spot marker.
export const iconPower = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <rect x="5" y="18" width="38" height="12" rx="6" fill="#fff6df" stroke="#c98a12" stroke-width="2.4"/>
  <rect x="8" y="21" width="19" height="6" rx="3" fill="#ffd24d"/>
  <path d="M10 22.6h12" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" opacity="0.9"/>
  <path d="M30 11.5v25" stroke="#b8423f" stroke-width="6" stroke-linecap="round"/>
  <path d="M30 11.5v25" stroke="#ff8a7a" stroke-width="2.6" stroke-linecap="round"/>
</svg>`

// ─── Audio icons ─────────────────────────────────────────────────────────

// Music notes — soundtrack / now playing.
export const iconMusic = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M18 9.4 37 5v8l-19 4.4Z" fill="#b9b3f2" stroke="#5a4a9a" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M18 13v18M37 9v18" stroke="#5a4a9a" stroke-width="3" stroke-linecap="round"/>
  <ellipse cx="13.6" cy="32.6" rx="6" ry="5" fill="#ff9fc0" stroke="#a83f6a" stroke-width="2.4"/>
  <ellipse cx="32.6" cy="28.6" rx="6" ry="5" fill="#ff9fc0" stroke="#a83f6a" stroke-width="2.4"/>
  <path d="M10.6 31.2a3.4 3 0 0 1 2.6-1.8M29.6 27.2a3.4 3 0 0 1 2.6-1.8" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"/>
  ${SPARK(41, 37, 0.8)}
</svg>`

// Speaker with sound waves — audio on.
export const iconVolume = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M8 18.5h6.5l9-7v25l-9-7H8a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z" fill="#ffd24d" stroke="#c98a12" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M9 21.4h4" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.95"/>
  <path d="M30 18a8 8 0 0 1 0 12M35 13a14.5 14.5 0 0 1 0 22" stroke="#3f8fd0" stroke-width="3" stroke-linecap="round"/>
</svg>`

// Speaker muted.
export const iconMute = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M8 18.5h6.5l9-7v25l-9-7H8a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z" fill="#dfe3ec" stroke="#6b7690" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M9 21.4h4" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.95"/>
  <path d="M30 19l10 10M40 19 30 29" stroke="#b8423f" stroke-width="6" stroke-linecap="round"/>
  <path d="M30 19l10 10M40 19 30 29" stroke="#ff8a7a" stroke-width="2.6" stroke-linecap="round"/>
</svg>`

// Previous track — skip back.
export const iconPrev = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <rect x="9" y="11" width="6" height="26" rx="3" fill="#9fe0bf" stroke="#2f855c" stroke-width="2.2"/>
  <path d="M37 13.4v21.2a2 2 0 0 1-3.1 1.7L19.6 25.7a2 2 0 0 1 0-3.4L33.9 11.7a2 2 0 0 1 3.1 1.7Z" fill="#9fe0bf" stroke="#2f855c" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M33.4 16.4 25 22" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.95"/>
</svg>`

// Next track — skip forward.
export const iconNext = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <rect x="33" y="11" width="6" height="26" rx="3" fill="#9fe0bf" stroke="#2f855c" stroke-width="2.2"/>
  <path d="M11 13.4v21.2a2 2 0 0 0 3.1 1.7l14.3-10.6a2 2 0 0 0 0-3.4L14.1 11.7a2 2 0 0 0-3.1 1.7Z" fill="#9fe0bf" stroke="#2f855c" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M14.6 16.4 20.4 20" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.95"/>
</svg>`

// ─── Profile / house-interior icons ─────────────────────────────────────

// Award rosette — certificates.
export const iconBadge = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M17 27 13 42l6-3.2 3.6 5.2 3-14.6" fill="#7ea2ff" stroke="#3f5fc0" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M31 27l4 15-6-3.2-3.6 5.2-3-14.6" fill="#ff8a7a" stroke="#b8423f" stroke-width="2.4" stroke-linejoin="round"/>
  <circle cx="24" cy="18.5" r="13" fill="#ffd24d" stroke="#c98a12" stroke-width="2.6"/>
  <circle cx="24" cy="18.5" r="7" fill="#fff6c8" stroke="#c98a12" stroke-width="1.8"/>
  <path d="m24 14.4 1.3 2.6 2.9.4-2.1 2 .5 2.9-2.6-1.4-2.6 1.4.5-2.9-2.1-2 2.9-.4Z" fill="#ffd24d"/>
  <path d="M14.2 14.6a10.4 10.4 0 0 1 5-5.2" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
</svg>`

// GitHub — the mark on a round ink sticker.
export const iconGithub = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <circle cx="24" cy="24" r="20" fill="#4b4466" stroke="#2c2740" stroke-width="2.4"/>
  <path transform="translate(9.6 9.6) scale(1.2)" fill="#ffffff" d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.9-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.89 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.56-1.11-4.56-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.58 9.58 0 0 1 5 0c1.91-1.3 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/>
  <circle cx="24" cy="24" r="20" stroke="#2c2740" stroke-width="2.4"/>
</svg>`

// LinkedIn — the mark on a blue rounded sticker.
export const iconLinkedin = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <rect x="4.5" y="4.5" width="39" height="39" rx="10" fill="#3f8fd8" stroke="#1f5a9a" stroke-width="2.4"/>
  <path d="M10 13.4a6 6 0 0 1 5-4.4" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.6"/>
  <path transform="translate(11 11) scale(1.08)" fill="#ffffff" d="M4.98 3.5a2.5 2.5 0 1 1-.02 5 2.5 2.5 0 0 1 .02-5ZM3 9h4v12H3V9Zm7 0h3.8v1.7h.05c.53-1 1.83-2.05 3.77-2.05 4.03 0 4.78 2.65 4.78 6.1V21h-4v-5.5c0-1.31-.03-3-1.83-3-1.83 0-2.11 1.43-2.11 2.9V21h-4V9Z"/>
</svg>`

// Envelope — email, with a heart seal.
export const iconMail = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <rect x="5" y="11" width="38" height="27" rx="5" fill="#fff6df" stroke="#a8722e" stroke-width="2.4"/>
  <path d="m7 14 17 13 17-13" stroke="#a8722e" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="#ffe9b0"/>
  <path d="M24 33.4s-5.6-3.4-5.6-7c0-1.8 1.4-3.2 3.1-3.2 1.1 0 2 .6 2.5 1.4.5-.8 1.4-1.4 2.5-1.4 1.7 0 3.1 1.4 3.1 3.2 0 3.6-5.6 7-5.6 7Z" fill="#ff7a8a" stroke="#a83f4a" stroke-width="1.8" stroke-linejoin="round"/>
</svg>`

// Isometric cube — 3D / rendering.
export const iconCube = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M24 5 41 14v20L24 43 7 34V14Z" fill="#8fb0ff"/>
  <path d="M7 14 24 23l17-9-17-9Z" fill="#cddcff"/>
  <path d="M24 23v20l17-9V14Z" fill="#6a8de8"/>
  <path d="M24 5 41 14v20L24 43 7 34V14Z" stroke="#3f5fc0" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="M7.6 14.2 24 23l16.4-8.8M24 23v19.6" stroke="#3f5fc0" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M12.6 14.4 22 9.4" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.95"/>
</svg>`

// Bouncing ball with motion arc — physics.
export const iconPhysics = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M6 28C7 16 13 8.4 22 6.4" stroke="#a8722e" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="0.1 5.4"/>
  <path d="M7 40h34" stroke="#7a5a3a" stroke-width="3" stroke-linecap="round"/>
  <ellipse cx="31" cy="39.4" rx="7" ry="1.6" fill="#7a5a3a" opacity="0.25"/>
  <circle cx="31" cy="28" r="9" fill="#ff8a7a" stroke="#b8423f" stroke-width="2.6"/>
  <path d="M25.6 25a6.4 6.4 0 0 1 3.4-3.4" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
</svg>`

// Database cylinder — Firebase / storage.
export const iconDatabase = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M9 11v26c0 3.3 6.7 6 15 6s15-2.7 15-6V11" fill="#9fe0bf" stroke="#2f855c" stroke-width="2.4"/>
  <path d="M9 24c0 3.3 6.7 6 15 6s15-2.7 15-6" stroke="#2f855c" stroke-width="2.4"/>
  <ellipse cx="24" cy="11" rx="15" ry="6" fill="#d4f7e6" stroke="#2f855c" stroke-width="2.4"/>
  <path d="M13 17v5M13 30v5" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.95"/>
  <circle cx="33" cy="20.6" r="1.6" fill="#2f855c"/><circle cx="33" cy="33.6" r="1.6" fill="#2f855c"/>
</svg>`

// Paint palette — art / models.
export const iconPalette = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M24 5C13 5 5 12.8 5 23s8.1 19 18.4 19c2.8 0 4.4-1.7 4.4-3.8 0-1.2-.6-2-1.2-2.8-.6-.8-1.2-1.6-1.2-2.8 0-2.2 1.8-4 4-4h4.6c5.2 0 9-3.9 9-8.6C42.4 11.6 34.2 5 24 5Z" fill="#f2c58e" stroke="#8a5426" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M10.6 17a13 13 0 0 1 7-7.4" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
  <circle cx="15" cy="22" r="3.2" fill="#ff8a7a" stroke="#8a5426" stroke-width="1.4"/>
  <circle cx="22" cy="14.4" r="3.2" fill="#ffd24d" stroke="#8a5426" stroke-width="1.4"/>
  <circle cx="31" cy="15" r="3.2" fill="#7fd29a" stroke="#8a5426" stroke-width="1.4"/>
  <circle cx="15.6" cy="31" r="3.2" fill="#8fb0ff" stroke="#8a5426" stroke-width="1.4"/>
</svg>`

// Heart — credits / thanks.
export const iconHeart = `
<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
  <path d="M24 41S7 30.8 7 19.6C7 14 11.3 9.6 16.6 9.6c3 0 5.8 1.6 7.4 4 1.6-2.4 4.4-4 7.4-4C36.7 9.6 41 14 41 19.6 41 30.8 24 41 24 41Z" fill="#ff8aa6" stroke="#a83f5e" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="M12.4 18.4a5 5 0 0 1 4-4.2" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" opacity="0.95"/>
  ${SPARK(40, 8, 0.85)}
</svg>`

// ─── Illustrated HUD art (Petit Planet's sticker style) ───────────────────
// Same family as the settings gear and map in index.html (.hud-icon): soft
// gradients, an outline in a darker shade of their own colour, a white gloss
// stroke. Used by the minigame exit and help buttons, labelled underneath.
// Gradient ids are prefixed per icon: two buttons on screen at once must not
// share one.

// An open wooden door with a coral arrow stepping out of it.
export const artExit = `
<svg class="hud-icon-art" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="hud-exit-wood" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffc98a"/><stop offset="1" stop-color="#d98242"/>
    </linearGradient>
    <linearGradient id="hud-exit-arrow" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffa594"/><stop offset="1" stop-color="#e5484a"/>
    </linearGradient>
  </defs>
  <rect x="7" y="6" width="22" height="36" rx="2.5" fill="#6b4a7a" stroke="#4a2f57" stroke-width="2.4"/>
  <path d="M7.5 6.5 19 10.5v34L7.5 41.5Z" fill="url(#hud-exit-wood)" stroke="#8a4f22" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M10.5 12.5v9" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.85"/>
  <circle cx="15.6" cy="27" r="1.9" fill="#ffe27a" stroke="#8a4f22" stroke-width="1.4"/>
  <path d="M23 19.5h9v-5.5l11 10-11 10v-5.5h-9Z" fill="url(#hud-exit-arrow)" stroke="#a52f38" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M25.5 22h6" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" opacity="0.8"/>
</svg>`

// A round mint speech bubble with a question mark.
export const artHelp = `
<svg class="hud-icon-art" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="hud-help-fill" x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0" stop-color="#d4f7e6"/><stop offset="0.55" stop-color="#8fdcb6"/><stop offset="1" stop-color="#5cbf8d"/>
    </linearGradient>
  </defs>
  <path d="M24 5c10.5 0 19 7.6 19 17s-8.5 17-19 17c-2.2 0-4.3-.3-6.3-.9L8.5 42.5l2.4-8.6C7.3 30.6 5 26.5 5 22 5 12.6 13.5 5 24 5Z"
    fill="url(#hud-help-fill)" stroke="#2f855c" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="M11.5 16.5a13.5 13.5 0 0 1 7-6.4" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" opacity="0.9"/>
  <path d="M19 18.2a5.2 5.2 0 0 1 10.2 1.4c0 3.6-5 4-5 7.6" fill="none" stroke="#2f855c" stroke-width="6.4" stroke-linecap="round"/>
  <path d="M19 18.2a5.2 5.2 0 0 1 10.2 1.4c0 3.6-5 4-5 7.6" fill="none" stroke="#ffffff" stroke-width="3.2" stroke-linecap="round"/>
  <circle cx="24.2" cy="32.4" r="3.2" fill="#2f855c"/>
  <circle cx="24.2" cy="32.4" r="1.7" fill="#ffffff"/>
  <path d="M41 3.5l1.1 2.9 2.9 1.1-2.9 1.1-1.1 2.9-1.1-2.9-2.9-1.1 2.9-1.1z" fill="#fff4a8" stroke="#d99a2b" stroke-width="0.9" stroke-linejoin="round"/>
</svg>`
