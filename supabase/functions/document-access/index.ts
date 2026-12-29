import { authenticateRequest, requireRole } from '../_shared/supabase.ts'
import { AuthError, jsonResponse, readJson, requiredString, requiredUuid, safeRpcError, serve } from '../_shared/http.ts'
import { enforceRateLimit } from '../_shared/rate-limit.ts'

interface Body { action?: unknown; inspectionId?: unknown; documentId?: unknown; documentType?: unknown; grantId?: unknown }

serve(async (request) => {
  const context = await authenticateRequest(request)
  requireRole(context, ['police'])
  const body = await readJson<Body>(request)
  const action = requiredString(body.action, 'action', 20)

  if (action === 'grant') {
    await enforceRateLimit(context, 'document_grant')
    const inspectionId = requiredUuid(body.inspectionId, 'inspectionId')
    const documentId = requiredUuid(body.documentId, 'documentId')
    const documentType = requiredString(body.documentType, 'documentType', 16)
    if (documentType !== 'driver' && documentType !== 'vehicle') {
      throw new AuthError('documentType must be driver or vehicle', 400)
    }
    const configuredSeconds = Deno.env.get('PS5_DOCUMENT_GRANT_SECONDS')
    const duration = Number(configuredSeconds)
    if (!configuredSeconds || !Number.isSafeInteger(duration) || duration < 1) {
      throw new AuthError('Document grant duration is not configured; access is disabled', 503)
    }
    const { data: grant, error } = await context.db.rpc('grant_inspection_document_access', {
      p_police_user_id: context.user.id,
      p_inspection_id: inspectionId,
      p_document_type: documentType,
      p_document_id: documentId,
      p_duration_seconds: duration,
    })
    if (error) safeRpcError(error, 'grant_inspection_document_access')
    if (!grant) throw new AuthError('Document access grant could not be created for this inspection subject', 409)
    const data = Array.isArray(grant) ? grant[0] : grant
    return jsonResponse(request, 201, {
      ok: true,
      grantId: data.id,
      expiresAt: data.expires_at,
      access: 'Use authenticated private Storage reads; no public or signed URL is issued',
    })
  }

  if (action === 'revoke') {
    await enforceRateLimit(context, 'document_grant')
    const grantId = requiredUuid(body.grantId, 'grantId')
    const { data: grant, error } = await context.db.rpc('revoke_inspection_document_access', {
      p_police_user_id: context.user.id,
      p_grant_id: grantId,
    })
    if (error) safeRpcError(error, 'revoke_inspection_document_access')
    if (!grant) throw new AuthError('Active document grant was not found for this officer', 404)
    const data = Array.isArray(grant) ? grant[0] : grant
    return jsonResponse(request, 200, { ok: true, grantId: data.id, revokedAt: data.revoked_at })
  }

  return jsonResponse(request, 400, { error: 'Unsupported operation' })
})
