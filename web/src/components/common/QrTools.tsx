import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import QRCode from 'qrcode'

export function QrTokenDisplay({ token, subtitle = 'Opaque credential · contains no personal details' }: { token: string; subtitle?: string }) {
  const [dataUrl, setDataUrl] = useState<string>('')
  const [error, setError] = useState<string>('')

  useEffect(() => {
    let active = true
    void QRCode.toDataURL(token, { width: 220, margin: 2, errorCorrectionLevel: 'M' })
      .then((url) => { if (active) { setDataUrl(url); setError('') } })
      .catch(() => { if (active) setError('Could not render QR image for this token.') })
    return () => { active = false }
  }, [token])

  return (
    <div className='ps5-qr-card' role='status'>
      <div>
        <strong>Issued Night Permit QR Credential</strong>
        <p>{subtitle}</p>
        <code className='ps5-qr-token'>{token}</code>
      </div>
      {error ? <p className='desk-inline-error'>{error}</p> : dataUrl && <img className='ps5-qr-image' src={dataUrl} alt='Opaque PS-5 night permit QR code' />}
    </div>
  )
}

export function QrCameraScanner({
  onTokenDetected,
  label = 'Camera QR Scanner',
  disabled = false,
}: {
  onTokenDetected: (token: string) => void
  label?: string
  disabled?: boolean
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const [scanning, setScanning] = useState(false)
  const [status, setStatus] = useState('')

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null
    }
    setScanning(false)
  }, [])

  useEffect(() => () => stopCamera(), [stopCamera])

  const startCamera = async () => {
    if (disabled) return
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setStatus('Camera scanning is unavailable in this browser context. Use the manual opaque token field below.')
      return
    }
    setStatus('Requesting camera permission…')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
      streamRef.current = stream
      setScanning(true)
      setStatus('Camera active. Point at the driver QR credential.')
      const video = videoRef.current
      if (video) {
        video.srcObject = stream
        await video.play()
      }
      timerRef.current = window.setInterval(() => {
        const v = videoRef.current
        const canvas = canvasRef.current
        if (!v || !canvas || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return
        canvas.width = v.videoWidth
        canvas.height = v.videoHeight
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const decoded = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'dontInvert' })
        if (decoded?.data && decoded.data.trim()) {
          const token = decoded.data.trim()
          stopCamera()
          setStatus('QR captured from camera. Submitting to backend verification…')
          onTokenDetected(token)
        }
      }, 260)
    } catch {
      stopCamera()
      setStatus('Camera permission was denied or no camera device was found. Use the manual opaque token fallback.')
    }
  }

  return (
    <div className='ps5-qr-scanner'>
      <div className='desk-action-row'>
        <strong>{label}</strong>
        {!scanning ? (
          <button type='button' className='desk-button desk-button-secondary' disabled={disabled} onClick={() => void startCamera()}>
            Start camera QR scan
          </button>
        ) : (
          <button type='button' className='desk-button desk-button-secondary' onClick={stopCamera}>
            Stop camera
          </button>
        )}
      </div>
      {status && <p className='desk-help'>{status}</p>}
      <video ref={videoRef} className={scanning ? 'ps5-qr-video' : 'ps5-qr-video-hidden'} playsInline muted />
      <canvas ref={canvasRef} className='ps5-qr-canvas-hidden' />
    </div>
  )
}
