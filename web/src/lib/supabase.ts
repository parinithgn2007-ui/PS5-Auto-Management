import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim()
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY)?.trim()

function normalizeProjectUrl(value: string | undefined): string | null {
  if (!value) return null
  if (/^https?:\/\//i.test(value)) return value
  if (/^localhost(?::\d+)?(?:\/.*)?$/i.test(value)) return `http://${value}`
  if (/^[a-z0-9-]+\.supabase\.co(?:\/.*)?$/i.test(value)) return `https://${value}`
  return value
}

const normalizedSupabaseUrl = normalizeProjectUrl(supabaseUrl)

function validateConfiguration(value: string | undefined, normalizedUrl: string | null, key: string | undefined): string | null {
  const missing: string[] = []
  if (!value) missing.push('VITE_SUPABASE_URL')
  if (!key) missing.push('VITE_SUPABASE_ANON_KEY (or VITE_SUPABASE_PUBLISHABLE_KEY)')
  if (missing.length) return `Supabase configuration is incomplete: missing ${missing.join(' and ')}. Check web/.env.local and restart Vite.`
  try {
    if (!normalizedUrl) return 'Supabase URL validation failed: no usable URL was provided.'
    const parsed = new URL(normalizedUrl)
    if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost') return 'Supabase URL validation failed: use an HTTPS project URL (localhost is allowed for development).'
    if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') return 'Supabase URL validation failed: the host must be a project hostname or localhost.'
    if (key && !key.startsWith('sb_publishable_') && !key.startsWith('eyJ')) return 'Supabase key validation failed: the configured public key format is not recognized.'
    return null
  } catch {
    return 'Supabase URL validation failed: the configured value is not a valid project URL. Use a hostname such as project-id.supabase.co (https:// is added when omitted).'
  }
}

export const supabaseConfigurationError = validateConfiguration(supabaseUrl, normalizedSupabaseUrl, supabaseAnonKey)

export const supabase = supabaseConfigurationError
  ? null
  : createClient(normalizedSupabaseUrl!, supabaseAnonKey!, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    })
