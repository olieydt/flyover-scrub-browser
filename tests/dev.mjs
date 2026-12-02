// The dev server, from a cold start, in the browsers given. Firefox needs the add-on AAC encoder.
import { rmSync } from 'node:fs'
import { chromium, firefox } from 'playwright'
import { createServer } from 'vite'

const cacheDir = 'tests/.out/vite-dev-cache'
let failed = false
for (const [name, launch] of [['firefox', () => firefox.launch()], ['chrome', () => chromium.launch({ channel: 'chrome' })]]) {
  rmSync(cacheDir, { recursive: true, force: true })
  const server = await createServer({ cacheDir, server: { port: 5399 }, logLevel: 'warn' })
  await server.listen()
  const b = await launch()
  const p = await b.newPage()
  await p.goto(server.resolvedUrls.local[0])
  for (const attempt of [1, 2]) {
    await p.setInputFiles('#file', 'tests/.out/in/clip.mkv')
    const done = p.locator('a.primary'), err = p.locator('.error')
    await done.or(err).waitFor({ timeout: 60_000 })
    const bad = await err.count()
    if (bad) failed = true
    console.log(bad ? 'FAIL' : 'ok  ', name, 'dev server, video', attempt, bad ? await err.textContent() : '')
    await p.getByRole('button', { name: /another/ }).click()
  }
  await b.close()
  await server.close()
}
process.exit(failed ? 1 : 0)
