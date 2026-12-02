import { BufferTarget, StreamTarget, type Target } from 'mediabunny'

/**
 * Where the result is written. Disk-backed private browser storage (OPFS) when
 * available, so large videos don't have to fit in memory; memory otherwise.
 */
export interface Destination {
  target: Target
  finish(mimeType: string): Promise<Blob>
  discard(): Promise<void>
}

interface SyncAccess {
  write(data: Uint8Array, options: { at: number }): number
  flush(): void
  close(): void
}

const DIR = 'scrubbed'

/** Holds a lock for as long as this worker lives, so other tabs leave our file alone. */
function holdLock(name: string) {
  return new Promise<void>((resolve) => {
    void navigator.locks.request(name, () => {
      resolve()
      return new Promise(() => {})
    })
  })
}

async function removeAbandoned(dir: FileSystemDirectoryHandle) {
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
    await navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
      if (lock) await dir.removeEntry(name).catch(() => {})
    })
  }
}

async function onDisk(): Promise<Destination> {
  const root = await navigator.storage.getDirectory()
  const dir = await root.getDirectoryHandle(DIR, { create: true })
  await removeAbandoned(dir)
  const name = crypto.randomUUID()
  await holdLock(name)
  const handle = await dir.getFileHandle(name, { create: true })
  // Workers only, so TypeScript's DOM types leave it out
  const access = await (handle as unknown as { createSyncAccessHandle(): Promise<SyncAccess> }).createSyncAccessHandle()
  const writable = new WritableStream<{ data: Uint8Array; position: number }>({
    write({ data, position }) {
      let done = 0
      while (done < data.length) {
        const n = access.write(data.subarray(done), { at: position + done })
        if (n <= 0) throw new Error('Out of browser storage')
        done += n
      }
    },
  })
  return {
    target: new StreamTarget(writable, { chunked: true, chunkSize: 4 << 20 }),
    async finish(mimeType) {
      access.flush()
      access.close()
      const f = await handle.getFile()
      return f.slice(0, f.size, mimeType)
    },
    async discard() {
      try {
        access.close()
      } catch {}
      await dir.removeEntry(name).catch(() => {})
    },
  }
}

export async function openDestination(): Promise<Destination> {
  try {
    return await onDisk()
  } catch {
    const target = new BufferTarget()
    return {
      target,
      finish: async (mimeType) => new Blob([target.buffer!], { type: mimeType }),
      discard: async () => {},
    }
  }
}
