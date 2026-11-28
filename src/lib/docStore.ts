import type { Document } from '@/types/database'

/**
 * Device-local store for applicant documents (photo, ID proof, certificate).
 *
 * These are base64 images of roughly 100–300 KB each. Keeping them in localStorage next to the
 * rest of the app state fills the browser's ~5 MB quota after a few dozen applications, at which
 * point every save fails. IndexedDB has a far larger quota, so the heavy payloads live here and
 * localStorage only keeps the lightweight records.
 */

const DB_NAME = 'mythree_documents'
const STORE = 'documents'
const DB_VERSION = 1

export interface StoredDocument {
  key: string
  application_id: string
  kind: Document['kind']
  storage_path: string
  verified: boolean
}

export function documentKey(applicationId: string, kind: string): string {
  return `${applicationId}:${kind}`
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'key' }).createIndex('application_id', 'application_id')
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open document store'))
    request.onblocked = () => reject(new Error('Document store is blocked by another tab'))
  })
}

/** Saves documents; resolves with the keys that were written. */
export async function putDocuments(docs: StoredDocument[]): Promise<string[]> {
  if (docs.length === 0) return []
  const db = await openDb()
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      for (const doc of docs) store.put(doc)
      tx.oncomplete = () => resolve(docs.map(d => d.key))
      tx.onerror = () => reject(tx.error ?? new Error('Could not save documents'))
      tx.onabort = () => reject(tx.error ?? new Error('Saving documents was aborted'))
    })
  } finally {
    db.close()
  }
}

export async function getAllDocuments(): Promise<StoredDocument[]> {
  const db = await openDb()
  try {
    return await new Promise<StoredDocument[]>((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll()
      request.onsuccess = () => resolve(request.result as StoredDocument[])
      request.onerror = () => reject(request.error ?? new Error('Could not read documents'))
    })
  } finally {
    db.close()
  }
}
