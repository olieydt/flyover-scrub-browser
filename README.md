# flyover scrub

A single page that removes aircraft Doppler traces, grid hum and metadata from a video, entirely in the browser.
A TypeScript port of [flyover-scrub](https://github.com/lizTheDeveloper/flyover-scrub) (MIT) at commit `ebeda9f`.

    npm install
    npm run dev       # local development (the network lock is only in the build)
    npm run build     # static site in dist/, host it anywhere

## Proof that it matches the original

Needs macOS (`say`), `uv`, `ffmpeg`, Chrome, and `npx playwright install firefox`.

    npm run setup     # once: Python environment from the original's lock file
    npm run proof     # everything below, in order

| Command | What it shows |
|---|---|
| `npm run fixtures` then `npm test` | Runs the unmodified Python (`reference/`) on 24 signals and saves its noise and every intermediate stage. The port, given the same noise, must find the same floor, exactly the same ridges and replaced bins, and the same output samples. Also checks that small deliberate changes make the comparison fail. |
| `npm run videos` then `npm run e2e` | Chrome and Firefox on the built site: pictures identical, audio in sync, planted metadata and extra tracks gone, no requests possible. |
| `npm run attack` | The original project's own location attack on the files before and after. |

## Differences from the original

Listed at the top of `src/scrub/scrub.ts`. The one behavioural fix: audio followed by digital silence makes the original output all NaN.

## Checking a real recording

    reference/setup.sh
    cd reference/flyover-scrub && export PYTHONPATH=src
    # while recording, start this first (sends the position you type to the public adsb.lol API):
    .venv/bin/python -m flyover_scrub.adsb --at LAT,LON --minutes 10 -o ../flights.jsonl
    # afterwards; --at and --start are needed for the scrubbed file, whose tags are gone:
    .venv/bin/python -m flyover_scrub.audit original.MOV --flights ../flights.jsonl
    .venv/bin/python -m flyover_scrub.audit scrubbed.mp4 --flights ../flights.jsonl --at LAT,LON --start 2026-11-28T16:00:00-08:00
