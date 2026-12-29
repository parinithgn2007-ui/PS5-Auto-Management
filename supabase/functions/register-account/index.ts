import { createClient } from 'npm:@supabase/supabase-js@2'
import { AuthError, getServiceClient } from '../_shared/supabase.ts'
import { jsonResponse, readJson, requiredString, safeRpcError, serve } from '../_shared/http.ts'

interface RegisterBody {
  fullName?: unknown
  email?: unknown
  phone?: unknown
  password?: unknown
  role?: unknown
  acceptedTerms?: unknown
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const PHONE_PATTERN = /^\+?[1-9]\d{7,14}$/

function normalizePhone(raw: string): string {
  const compact = raw.replace(/[\s()-]+/g, '')
  const candidate = /^\d{10}$/.test(compact) ? `+91${compact}` : compact
  if (!PHONE_PATTERN.test(candidate)) {
    throw new AuthError('Enter a valid phone number (e.g. 10-digit mobile or +91 format)', 400)
  }
  return candidate
}

function validateStrongPassword(password: string): void {
  if (password.length < 8 || password.length > 128) {
    throw new AuthError('Password must be between 8 and 128 characters', 400)
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    throw new AuthError('Password must include uppercase, lowercase, a number, and a special character', 400)
  }
}

serve(async (request) => {
  const body = await readJson<RegisterBody>(request)
  const fullName = requiredString(body.fullName, 'fullName', 120)
  if (fullName.length < 2) throw new AuthError('Full name must be at least 2 characters', 400)

  const email = requiredString(body.email, 'email', 254).toLowerCase()
  if (!EMAIL_PATTERN.test(email)) throw new AuthError('Enter a valid email address', 400)

  const phone = normalizePhone(requiredString(body.phone, 'phone', 24))
  if (typeof body.password !== 'string') throw new AuthError('Password is required', 400)
  validateStrongPassword(body.password)

  const role = requiredString(body.role, 'role', 20)
  if (role !== 'driver' && role !== 'passenger') {
    throw new AuthError('Public registration is permitted only for driver or passenger accounts', 403)
  }
  if (body.acceptedTerms !== true) {
    throw new AuthError('You must accept the terms and privacy policy to register', 400)
  }

  const db = getServiceClient()

  // Guard against duplicate email before creating an Auth account.
  const { data: existingProfile } = await db.from('profiles').select('id').ilike('email', email).maybeSingle()
  if (existingProfile?.id) {
    throw new AuthError('An account with this email already exists. Sign in or reset your password.', 409)
  }

  const autoConfirm = Deno.env.get('PS5_SIGNUP_AUTO_CONFIRM') === 'true'
  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim() ?? ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim() ?? ''

  let createdUserId = ''
  let requiresEmailVerification = false

  if (autoConfirm || !anonKey) {
    const { data, error } = await db.auth.admin.createUser({
      email,
      password: body.password,
      email_confirm: autoConfirm,
      user_metadata: { display_name: fullName },
    })
    if (error || !data.user) {
      const msg = error?.message ?? 'Account could not be created'
      if (/already|exists|registered/i.test(msg)) {
        throw new AuthError('An account with this email already exists. Sign in or reset your password.', 409)
      }
      throw new AuthError(msg, 400)
    }
    createdUserId = data.user.id
    requiresEmailVerification = !autoConfirm
  } else {
    // Use standard Supabase Auth signUp so project email-confirmation settings and verification emails work automatically.
    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
    const { data, error } = await authClient.auth.signUp({
      email,
      password: body.password,
      options: { data: { display_name: fullName } },
    })
    if (error) {
      if (/already|exists|registered/i.test(error.message)) {
        throw new AuthError('An account with this email already exists. Sign in or reset your password.', 409)
      }
      throw new AuthError(error.message, 400)
    }
    if (!data.user || (Array.isArray(data.user.identities) && data.user.identities.length === 0)) {
      throw new AuthError('An account with this email already exists. Sign in or reset your password.', 409)
    }
    createdUserId = data.user.id
    requiresEmailVerification = !data.session
  }

  const { error: provisionError } = await db.rpc('provision_public_account', {
    p_user_id: createdUserId,
    p_display_name: fullName,
    p_phone: phone,
    p_email: email,
    p_role: role,
  })

  if (provisionError) {
    // Roll back orphaned Auth user if profile/role provisioning fails.
    await db.auth.admin.deleteUser(createdUserId).catch(() => undefined)
    safeRpcError(provisionError, 'provision_public_account')
  }

  return jsonResponse(request, 201, {
    ok: true,
    userId: createdUserId,
    role,
    requiresEmailVerification,
  })
})
