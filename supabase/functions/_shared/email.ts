import nodemailer from 'npm:nodemailer@6.9.16'

export interface ApprovalEmailContent {
  subject: string
  text: string
  html: string
}

export interface EmailProviderConfig {
  configured: boolean
  providerName: string
  host: string
  port: number
  username: string
  password: string
  fromEmail: string
  reasonCode: string | null
}

export interface EmailSendResult {
  status: 'sent' | 'pending' | 'failed'
  attempted: boolean
  providerName: string
  providerReference: string | null
  errorCode: string | null
}

export interface SmtpSentInfo {
  messageId?: string | null
  accepted?: unknown[]
  rejected?: unknown[]
}

export interface SmtpTransportLike {
  sendMail: (message: {
    from: string
    to: string
    subject: string
    text: string
    html: string
    headers?: Record<string, string>
  }) => Promise<SmtpSentInfo>
  close?: () => void
}

export type SmtpTransportFactory = (options: {
  host: string
  port: number
  secure: boolean
  requireTLS: boolean
  auth: { user: string; pass: string }
  tls: { rejectUnauthorized: boolean; minVersion: 'TLSv1.2' }
  connectionTimeout: number
  greetingTimeout: number
  socketTimeout: number
}) => SmtpTransportLike

const SIMPLE_EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/
const NAMED_EMAIL_PATTERN = /^[^<>]+<([^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,})>$/
const SMTP_HOST_PATTERN = /^[a-z0-9.-]+$/i
const DEFAULT_SMTP_TIMEOUT_MS = 10_000

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function cleanDisplayValue(value: string | null | undefined, fallback: string): string {
  const trimmed = (value ?? '').replace(/[\r\n]+/g, ' ').trim()
  return trimmed || fallback
}

export function normalizeRecipientEmail(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (!normalized || normalized.length > 254) return null
  return SIMPLE_EMAIL_PATTERN.test(normalized) ? normalized : null
}

export function isValidFromHeader(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 320 || /[\r\n]/.test(trimmed)) return false
  if (SIMPLE_EMAIL_PATTERN.test(trimmed)) return true
  const match = NAMED_EMAIL_PATTERN.exec(trimmed)
  return Boolean(match?.[1] && SIMPLE_EMAIL_PATTERN.test(match[1]))
}

export function maskEmailAddress(email: string | null | undefined): string | null {
  const normalized = normalizeRecipientEmail(email)
  if (!normalized) return null
  const [localPart, domain] = normalized.split('@')
  if (!localPart || !domain) return null
  const visible = localPart.slice(0, Math.min(2, localPart.length))
  return `${visible}${'*'.repeat(Math.max(1, Math.min(5, localPart.length - visible.length)))}@${domain}`
}

export function buildDriverApprovalEmail(driverNameInput: string | null | undefined): ApprovalEmailContent {
  const driverName = cleanDisplayValue(driverNameInput, 'Driver')
  const subject = 'Your PS-5 Driver Registration Is Successful!'
  const paragraphs = [
    `Dear ${driverName},`,
    'Congratulations!',
    'Your driver registration on the PS-5 Auto-Rickshaw & Traffic Police Management System has been successfully verified and approved.',
    'You can now access the driver services available to your approved account.',
    'Thank you for joining PS-5.',
    'Regards,\nPS-5 Administration Team.',
  ]
  const text = paragraphs.join('\n\n')
  const html = [
    `<p>Dear ${escapeHtml(driverName)},</p>`,
    '<p>Congratulations!</p>',
    '<p>Your driver registration on the PS-5 Auto-Rickshaw &amp; Traffic Police Management System has been successfully verified and approved.</p>',
    '<p>You can now access the driver services available to your approved account.</p>',
    '<p>Thank you for joining PS-5.</p>',
    '<p>Regards,<br />PS-5 Administration Team.</p>',
  ].join('\n')
  return { subject, text, html }
}

export function buildVehicleApprovalEmail(
  driverNameInput: string | null | undefined,
  vehicleNumberInput: string | null | undefined,
): ApprovalEmailContent {
  const driverName = cleanDisplayValue(driverNameInput, 'Driver')
  const vehicleNumber = cleanDisplayValue(vehicleNumberInput, 'Registered Vehicle')
  const subject = 'Your PS-5 Vehicle Registration Is Successful!'
  const paragraphs = [
    `Dear ${driverName},`,
    'Congratulations!',
    'Your vehicle registration has been successfully verified and approved on the PS-5 platform.',
    `Vehicle Registration Number: ${vehicleNumber}`,
    'Your vehicle is now marked as verified in the PS-5 system.',
    'Thank you for using PS-5.',
    'Regards,\nPS-5 Administration Team.',
  ]
  const text = paragraphs.join('\n\n')
  const html = [
    `<p>Dear ${escapeHtml(driverName)},</p>`,
    '<p>Congratulations!</p>',
    '<p>Your vehicle registration has been successfully verified and approved on the PS-5 platform.</p>',
    `<p><strong>Vehicle Registration Number:</strong> ${escapeHtml(vehicleNumber)}</p>`,
    '<p>Your vehicle is now marked as verified in the PS-5 system.</p>',
    '<p>Thank you for using PS-5.</p>',
    '<p>Regards,<br />PS-5 Administration Team.</p>',
  ].join('\n')
  return { subject, text, html }
}

export function getEmailProviderConfig(
  readEnv: (name: string) => string | undefined = (name) => Deno.env.get(name),
): EmailProviderConfig {
  const host = (readEnv('PS5_SMTP_HOST') ?? '').trim().toLowerCase()
  const portText = (readEnv('PS5_SMTP_PORT') ?? '587').trim()
  const port = Number(portText)
  const username = normalizeRecipientEmail(readEnv('PS5_SMTP_USERNAME')) ?? ''
  const password = (readEnv('PS5_SMTP_PASSWORD') ?? '').trim()
  const fromEmail = (readEnv('PS5_EMAIL_FROM') ?? '').trim()
  const providerName = 'gmail_smtp'

  const unconfigured = (reasonCode: string, activeProvider = providerName): EmailProviderConfig => ({
    configured: false,
    providerName: activeProvider,
    host,
    port: Number.isSafeInteger(port) ? port : 587,
    username: '',
    password: '',
    fromEmail: '',
    reasonCode,
  })

  if (!host && !username && !password && !fromEmail) {
    return unconfigured('email_provider_not_configured', 'unconfigured')
  }
  if (!host || !SMTP_HOST_PATTERN.test(host)) {
    return unconfigured('email_smtp_host_not_configured')
  }
  if (!Number.isSafeInteger(port) || (port !== 587 && port !== 465)) {
    return unconfigured('email_smtp_insecure_port')
  }
  if (!username || !password) {
    return unconfigured('email_provider_not_configured')
  }
  if (!isValidFromHeader(fromEmail)) {
    return unconfigured('email_sender_not_configured')
  }

  return {
    configured: true,
    providerName,
    host,
    port,
    username,
    password,
    fromEmail,
    reasonCode: null,
  }
}

function classifySmtpError(error: unknown): string {
  if (!error || typeof error !== 'object') return 'email_smtp_delivery_failed'
  const record = error as Record<string, unknown>
  const code = typeof record.code === 'string' ? record.code.toUpperCase() : ''
  const responseCode = typeof record.responseCode === 'number' && Number.isInteger(record.responseCode)
    ? record.responseCode
    : null
  const message = typeof record.message === 'string' ? record.message : ''

  if (code === 'EAUTH' || responseCode === 535 || responseCode === 534 || /invalid login|username and password not accepted/i.test(message)) {
    return 'email_smtp_auth_failed'
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || /timed out|timeout/i.test(message)) {
    return 'email_smtp_timeout'
  }
  if (/starttls|tls|certificate/i.test(message) || code === 'ETLS') {
    return 'email_smtp_starttls_failed'
  }
  if (code === 'ECONNECTION' || code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH' || code === 'ESOCKET') {
    return 'email_smtp_connection_failed'
  }
  if (responseCode !== null && responseCode >= 400 && responseCode <= 599) {
    return `email_smtp_${responseCode}`
  }
  return 'email_smtp_delivery_failed'
}

export async function sendTransactionalEmail(
  input: {
    to: string | null | undefined
    subject: string
    text: string
    html: string
    idempotencyKey?: string
  },
  options?: {
    config?: EmailProviderConfig
    createTransport?: SmtpTransportFactory
    timeoutMs?: number
  },
): Promise<EmailSendResult> {
  const config = options?.config ?? getEmailProviderConfig()
  const recipient = normalizeRecipientEmail(input.to)
  if (!recipient) {
    return {
      status: 'failed',
      attempted: true,
      providerName: config.providerName,
      providerReference: null,
      errorCode: 'recipient_email_invalid',
    }
  }
  if (!config.configured) {
    return {
      status: 'pending',
      attempted: false,
      providerName: config.providerName,
      providerReference: null,
      errorCode: config.reasonCode ?? 'email_provider_not_configured',
    }
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_SMTP_TIMEOUT_MS
  const transportFactory = options?.createTransport ?? (nodemailer.createTransport as unknown as SmtpTransportFactory)
  let transporter: SmtpTransportLike | null = null

  try {
    transporter = transportFactory({
      host: config.host,
      port: config.port,
      secure: config.port === 465,
      requireTLS: config.port === 587,
      auth: {
        user: config.username,
        pass: config.password,
      },
      tls: {
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
      },
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    })

    const info = await transporter.sendMail({
      from: config.fromEmail,
      to: recipient,
      subject: input.subject,
      text: input.text,
      html: input.html,
      ...(input.idempotencyKey ? { headers: { 'X-PS5-Idempotency-Key': input.idempotencyKey.slice(0, 128) } } : {}),
    })

    const rejected = Array.isArray(info?.rejected) ? info.rejected : []
    const messageId = typeof info?.messageId === 'string' ? info.messageId.trim() : ''
    if (rejected.length > 0) {
      return {
        status: 'failed',
        attempted: true,
        providerName: config.providerName,
        providerReference: null,
        errorCode: 'email_smtp_rejected',
      }
    }
    if (!messageId) {
      return {
        status: 'failed',
        attempted: true,
        providerName: config.providerName,
        providerReference: null,
        errorCode: 'email_smtp_invalid_response',
      }
    }

    return {
      status: 'sent',
      attempted: true,
      providerName: config.providerName,
      providerReference: messageId.slice(0, 120),
      errorCode: null,
    }
  } catch (error) {
    return {
      status: 'failed',
      attempted: true,
      providerName: config.providerName,
      providerReference: null,
      errorCode: classifySmtpError(error),
    }
  } finally {
    try {
      transporter?.close?.()
    } catch {
      // Closing a timed-out socket may throw; never surface socket cleanup errors over delivery status.
    }
  }
}
