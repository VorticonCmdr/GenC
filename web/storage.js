// What the page keeps in this browser: IndexedDB "GenC", store "battery"
// under the SHA-1 of the cartridge or disc and store "states" under [SHA-1, slot], both
// as { bytes, saved }. ROMs and file names are never stored.
let opening, database

function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('GenC', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('states')
      const battery = request.result.createObjectStore('battery')
      // Chrome drops the first write ever to a database if the page is being
      // closed (measured, docs/m3.md). This makes it an earlier one.
      battery.put(0, 'first')
      battery.delete('first')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      database = request.result
      database.onclose = database.onversionchange = () => {
        database.close()
        opening = database = undefined
      }
      resolve(database)
    }
  }).catch((error) => {
    opening = undefined
    throw error
  })
  return opening
}

// Resolves when the transaction is complete, so a full disk never looks
// like a save.
const run = (db, store, mode, act) =>
  new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode)
    const request = act(transaction.objectStore(store))
    transaction.commit()
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error)
  })

// With the database open, a write and its commit are sent at once. That gets
// one through while the page is being closed.
const use = async (...job) => run(database ?? (await open()), ...job)
const put = (store, key, bytes) => use(store, 'readwrite', (to) => to.put({ bytes, saved: new Date() }, key))
const get = (store, key) => use(store, 'readonly', (from) => from.get(key))

export const saveBattery = (sha1, bytes) => put('battery', sha1, bytes)
export const readBattery = async (sha1) => (await get('battery', sha1))?.bytes
export const saveSlot = (sha1, slot, bytes) => put('states', [sha1, slot], bytes)
export const readSlot = (sha1, slot) => get('states', [sha1, slot])

export async function identify(bytes) {
  if (!crypto.subtle) throw Error('GenC needs a page on https or localhost to tell cartridges apart.')
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes))
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
