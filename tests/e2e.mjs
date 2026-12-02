// Drives the built site in real browsers: uploads each test video, saves the result,
// and checks the saved file. usage: node tests/e2e.mjs [chrome|firefox ...]
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { chromium, firefox } from 'playwright'

const ROOT = new URL('..', import.meta.url).pathname
const DIST = join(ROOT, 'dist'), IN = join(ROOT, 'tests/.out/in')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.txt': 'text/plain' }
// The same headers production sends
const HEADERS = Object.fromEntries(JSON.parse(readFileSync(join(ROOT, 'firebase.json'), 'utf8')).hosting.headers[0].headers.map((h) => [h.key, h.value]))
const hits = []
const server = createServer((q, s) => {
  hits.push(`${q.method} ${q.url}`)
  const p = join(DIST, q.url.split('?')[0] === '/' ? 'index.html' : q.url)
  if (!existsSync(p) || !p.startsWith(DIST)) return s.writeHead(404).end()
  s.writeHead(200, { ...HEADERS, 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(readFileSync(p))
}).listen(0)
const URL_ = `http://localhost:${server.address().port}/`

let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
}
const sh = (cmd, ...a) => execFileSync(cmd, a, { maxBuffer: 1 << 30 })
const probe = (f) => JSON.parse(sh('ffprobe', '-v', 'error', '-show_streams', '-show_format', '-show_chapters', '-of', 'json', f))
const frames = (f) => sh('ffmpeg', '-v', 'error', '-i', f, '-map', '0:v:0', '-c', 'copy', '-f', 'framemd5', '-').toString().split('\n').filter((l) => l && l[0] !== '#').map((l) => l.split(',').map((s) => s.trim()))
const decoded = (f) => sh('ffmpeg', '-v', 'error', '-i', f, '-map', '0:v:0', '-f', 'md5', '-').toString()
/** Audio on the video's timeline, left channel. */
const pcm = (f, filter = 'anull') => {
  const b = sh('ffmpeg', '-v', 'error', '-i', f, '-map', '0:a:0', '-af', `aresample=async=1:first_pts=0,${filter}`, '-ac', '1', '-ar', '48000', '-f', 'f32le', '-')
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~3)))
}
const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length)
function bestLag(a, b, max = 4800) {
  const from = 48000 * 3.2, len = 48000 * 3
  let best = [0, -Infinity]
  for (let lag = -max; lag <= max; lag++) {
    let s = 0
    for (let i = from; i < from + len; i += 1) s += a[i | 0] * (b[(i | 0) + lag] ?? 0)
    if (s > best[1]) best = [lag, s]
  }
  return best[0]
}
/** Creation and modification times in every MP4/MOV header box. */
function mp4Dates(f) {
  const b = readFileSync(f), out = []
  for (const t of ['mvhd', 'tkhd', 'mdhd']) for (let i = b.indexOf(t); i >= 0; i = b.indexOf(t, i + 4)) {
    if (b[i + 4] > 1) continue
    out.push(b[i + 4] === 1 ? Number(b.readBigUInt64BE(i + 8)) : b.readUInt32BE(i + 8), b[i + 4] === 1 ? Number(b.readBigUInt64BE(i + 16)) : b.readUInt32BE(i + 12))
  }
  return out
}

const launch = { chrome: () => chromium.launch({ channel: 'chrome' }), firefox: () => firefox.launch() }
const want = process.argv.slice(2).length ? process.argv.slice(2) : ['chrome', 'firefox']
for (const name of want) {
  console.log(`\n=== ${name}`)
  const browser = await launch[name]()
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1200, height: 860 } })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.goto(URL_)
  const OUT = join(ROOT, 'tests/.out', name)
  mkdirSync(OUT, { recursive: true })
  await page.screenshot({ path: join(OUT, 'idle.png') })

  for (const file of readdirSync(IN).filter((f) => /\.(mov|mp4|mkv|webm)$/.test(f)).sort()) {
    const src = join(IN, file)
    console.log(`${file} ${(statSync(src).size / 1e6).toFixed(1)} MB`)
    const t0 = Date.now()
    const before = hits.length
    await page.setInputFiles('#file', src)
    if (file === 'phone.mov') await page.waitForTimeout(700).then(() => page.screenshot({ path: join(OUT, 'working.png') }))
    const done = page.locator('a.primary'), err = page.locator('.error')
    await done.or(err).waitFor({ timeout: 300_000 })
    if (file === 'not-a-video.mp4') {
      check('refused with a clear message', (await err.count()) === 1, await err.textContent())
      await page.screenshot({ path: join(OUT, 'error.png') })
      await page.getByRole('button', { name: 'Choose another' }).click()
      continue
    }
    if (await err.count()) {
      check('finished', false, (await err.textContent()) + ' | ' + errors.join(' | '))
      await page.getByRole('button', { name: 'Choose another' }).click()
      continue
    }
    const secs = (Date.now() - t0) / 1000
    if (file === 'phone.mov') await page.waitForTimeout(400).then(() => page.screenshot({ path: join(OUT, 'done.png'), fullPage: true }))
    const [dl] = await Promise.all([page.waitForEvent('download'), done.click()])
    const out = join(OUT, `${file}.${dl.suggestedFilename()}`)
    await dl.saveAs(out)
    check('finished', true, `${secs.toFixed(1)} s`)
    check('neutral file name', /^scrubbed\.\w+$/.test(dl.suggestedFilename()), dl.suggestedFilename())
    // page code loads on first use; after that nothing may be requested
    const extra = hits.slice(before).filter((h) => !/GET \/assets\//.test(h))
    check('no uploads or other requests', extra.length === 0, extra.join(', '))

    const pi = probe(src), po = probe(out)
    check('one video track, at most one audio track, no chapters', po.streams.filter((s) => s.codec_type === 'video').length === 1 && po.streams.length === Math.min(2, pi.streams.filter((s) => /video|audio/.test(s.codec_type)).length) && po.chapters.length === 0, po.streams.map((s) => s.codec_name).join('+'))
    const bytes = readFileSync(out).toString('latin1')
    check('no planted tags, places or dates anywhere in the file', !/SECRET|45\.5044|122\.6404|2023-08-10|ISO6709/.test(bytes))
    const tags = JSON.stringify([po.format.tags, po.streams.map((s) => s.tags)])
    check('no date or device tags', !/creation|date|location|make|model|title/i.test(tags), tags)
    if (/\.(mp4|mov)$/.test(out)) check('all header timestamps are zero', mp4Dates(out).every((d) => d === 0) && mp4Dates(out).length >= 4, mp4Dates(out).join(','))
    if (file !== 'trimmed.mp4') {
      const a = frames(src), b = frames(out)
      check('video packets identical', a.length === b.length && a.every((r, i) => r.at(-1) === b[i].at(-1)), `${b.length} packets`)
    }
    check('decoded pictures identical', decoded(src) === decoded(out))
    const rot = (p) => p.streams[0].side_data_list?.find((s) => 'rotation' in s)?.rotation ?? 0
    check('rotation kept', rot(pi) === rot(po), String(rot(po)))
    if (pi.streams.some((s) => s.codec_type === 'audio')) {
      const hp = 'highpass=f=3000:p=2,highpass=f=3000:p=2'
      // ffmpeg plays this MKV's AAC 1024 samples late (it ignores the encoder delay), so use the source recording
      const truth = file === 'clip.mkv' ? join(IN, 'mix48000.wav') : src
      const lag = bestLag(pcm(truth, hp), pcm(out, hp))
      check('audio in sync', Math.abs(lag) <= 48, `${(lag / 48).toFixed(2)} ms`)
      const lo = 'lowpass=f=1500,lowpass=f=1500'
      const x = pcm(src, lo), y = pcm(out, lo), n = Math.min(x.length, y.length) - 4800
      let d = 0
      for (let i = 0; i < n; i++) d += (x[i] - y[i + lag]) ** 2 || 0
      check('low-frequency audio was changed', Math.sqrt(d / n) > 0.05 * rms(x), `change is ${((100 * Math.sqrt(d / n)) / rms(x)).toFixed(0)}% of level`)
    }
    await page.getByRole('button', { name: 'Scrub another' }).click()
  }

  console.log('network lock')
  const tryFetch = (u) => fetch(u, { method: 'POST', body: 'x', mode: 'no-cors' }).then(() => 'SENT', () => 'blocked')
  check('page cannot send data', (await page.evaluate(tryFetch, URL_ + 'leak')) === 'blocked')
  const fromWorker = await page.evaluate((u) => new Promise((res) => {
    const src = `fetch(${JSON.stringify(u)},{method:'POST',body:'x',mode:'no-cors'}).then(()=>postMessage('SENT'),()=>postMessage('blocked'))`
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })))
    w.onmessage = (e) => res(e.data)
    w.onerror = () => res('worker error')
  }), URL_ + 'leak')
  check('workers cannot send data', fromWorker === 'blocked', fromWorker)
  check('server saw no leak', !hits.some((h) => h.includes('leak')))
  await page.waitForTimeout(2500)
  const left = await page.evaluate(async () => {
    try {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('scrubbed')
      let n = 0
      for await (const _ of d.keys()) n++
      return n
    } catch { return 0 }
  })
  check('no temporary files left in the browser', left === 0, String(left))
  const real = errors.filter((e) => !/leak|Content.Security.Policy|connect-src|UserError|isn.t a video format/i.test(e))
  check('no page errors', real.length === 0, real.slice(0, 3).join(' | '))
  await page.setViewportSize({ width: 390, height: 800 })
  await page.screenshot({ path: join(OUT, 'phone.png'), fullPage: true })
  await browser.close()
}
server.close()
console.log(failed ? `\n${failed} FAILED` : '\nall browser checks passed')
process.exit(failed ? 1 : 0)
