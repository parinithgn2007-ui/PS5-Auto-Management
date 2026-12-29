import { supabase } from '../../lib/supabase'

const ALLOWED_DOCUMENT_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
const ALLOWED_PHOTO_TYPES = new Map<string, RegExp>([
  ['image/jpeg', /\.jpe?g$/i],
  ['image/png', /\.png$/i],
  ['image/webp', /\.webp$/i],
])
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024

export function validatePrivateUploadFile(file: File): string | null {
  if (!ALLOWED_DOCUMENT_TYPES.has(file.type)) {
    return 'Only PDF, JPEG, PNG, or WebP files are allowed.'
  }
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    return 'File size must be between 1 byte and 5 MB.'
  }
  return null
}

export function validateDriverPhotoFile(file: { name: string; type: string; size: number }): string | null {
  const mime = file.type.toLowerCase()
  const expectedExt = ALLOWED_PHOTO_TYPES.get(mime)
  if (!expectedExt || !expectedExt.test(file.name)) {
    return 'Unsupported photograph format. Upload a valid JPG, JPEG, PNG, or WEBP image.'
  }
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    return 'Driver photograph must be 5 MB or smaller.'
  }
  return null
}

export function verifyImageDecodable(file: File): Promise<void> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve()
      else reject(new Error('Selected file is not a valid image.'))
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Selected file is not a readable JPG, PNG, or WEBP image.'))
    }
    img.src = objectUrl
  })
}

export function buildPrivateStoragePath(ownerId: string, scopeId: string, fileName: string): string {
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'document'
  const suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 8)
    : String(Date.now())
  return `${ownerId}/${scopeId}/${suffix}-${safeName}`
}

export async function uploadPrivateStorageObject(bucket: 'driver-documents' | 'vehicle-documents' | 'complaint-evidence', path: string, file: File): Promise<void> {
  if (!supabase) throw new Error('Supabase configuration is unavailable.')
  const { error } = await supabase.storage.from(bucket).upload(path, file, {
    contentType: file.type,
    upsert: false,
  })
  if (error) throw new Error(error.message)
}

export async function removePrivateStorageObject(bucket: 'driver-documents' | 'vehicle-documents' | 'complaint-evidence', path: string): Promise<void> {
  if (!supabase || !path) return
  await supabase.storage.from(bucket).remove([path])
}

export async function downloadPrivateObjectUrl(bucket: string, path: string): Promise<string> {
  if (!supabase) throw new Error('Supabase configuration is unavailable.')
  const { data, error } = await supabase.storage.from(bucket).download(path)
  if (error || !data) throw new Error(error?.message || 'Private file could not be downloaded under current RLS permissions.')
  return URL.createObjectURL(data)
}

export async function openPrivateStorageDocument(bucket: string, path: string): Promise<void> {
  const blobUrl = await downloadPrivateObjectUrl(bucket, path)
  window.open(blobUrl, '_blank', 'noopener,noreferrer')
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000)
}
