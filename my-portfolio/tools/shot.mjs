// Headless screenshot of the running dev server, for checking visual changes.
//
//   npx vite --port 5173 &            (from my-portfolio/)
//   node tools/shot.mjs --out /tmp/a.png [--url https://localhost:5173/]
//        [--time 0.5] [--wait 4000] [--eval "exp => { ... }"] [--w 1280 --h 720]
//
// --time sets Environment.timeOfDay (0 = night, 0.5 = noon) and stops the cycle.
// --eval runs a function on the Experience singleton before the capture
// (move the camera, teleport the character...). Prints the console errors.
import { createRequire } from 'module'
// Playwright is preinstalled globally, not a project dependency: resolve it the CommonJS way.
const { chromium } = createRequire(import.meta.url)('playwright')

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1]?.startsWith('--') || arr[i + 1] === undefined ? true : arr[i + 1]])
    return acc
}, []))

const url = args.url || 'https://localhost:5173/'
const out = args.out || 'shot.png'
const w = +(args.w || 1280), h = +(args.h || 720)

// No GPU here: headless WebGPU on SwiftShader drops its device, so hide
// navigator.gpu and let three fall back to its WebGL2 backend (same TSL).
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--use-angle=swiftshader'] })
const page = await browser.newPage({ viewport: { width: w, height: h }, ignoreHTTPSErrors: true })
await page.addInitScript(() => { try { delete Object.getPrototypeOf(navigator).gpu } catch {} })
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push(String(e)))

await page.goto(url, { waitUntil: 'load', timeout: 120000 })
const btn = page.locator('#loading-enter-btn')
await btn.waitFor({ state: 'visible', timeout: 120000 })
await page.waitForFunction(() => !document.getElementById('loading-enter-btn').disabled, null, { timeout: 180000 })
await btn.click()
// The entry sequence ends by publishing window.frameSpy: wait for it (the
// iris animation is slow without a GPU), then for --wait more ms.
await page.waitForFunction(() => !!window.frameSpy, null, { timeout: 300000 })
await page.waitForTimeout(+(args.wait || 1000))

await page.evaluate(async ({ time, code }) => {
    const { default: Experience } = await import('/Experience/Experience.js')
    const exp = new Experience()
    window.__exp = exp
    const env = exp.world?.environment
    if (time !== undefined && env) {
        env.timeOfDay = +time
        if (env.cycle) env.cycle.enabled = false
        env._applyTimeOfDay(+time)
    }
    if (code) await (0, eval)(code)(exp)
}, { time: args.time, code: typeof args.eval === 'string' ? args.eval : undefined })
await page.waitForTimeout(+(args.settle || 4000))
await page.screenshot({ path: out })
console.log('saved', out)
if (errors.length) console.log('console errors:\n' + errors.slice(0, 20).join('\n'))
await browser.close()
