import { ScanBarcode } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { readFrame } from './scanner-decode'
import './scanner.css'

export function Scanner({ onCode, manual }: { onCode: (code: string) => void; manual: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const stop = useRef<() => void>(() => {})
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useEffect(() => () => stop.current(), [])

  function close() {
    stop.current()
    dialog.current?.close()
  }

  async function start() {
    const preview = video.current
    if (!preview) return
    stop.current()
    if (!dialog.current?.open) dialog.current?.showModal()
    setError('')
    setMessage('Ouverture de la caméra…')
    let stream: MediaStream | undefined
    let stopped = false
    let timer: number
    function hidden() {
      if (document.hidden) close()
    }
    function failed(reason: string) {
      if (stopped) return
      stop.current()
      setError(reason)
    }
    function interrupted() {
      failed('Caméra interrompue. Réessayez ou saisissez le code.')
    }
    stop.current = () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', close)
      preview.removeEventListener('error', interrupted)
      stream?.getTracks().forEach((track) => {
        track.removeEventListener('ended', interrupted)
        track.stop()
      })
      preview.srcObject = null
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', close)
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        return failed('Caméra indisponible. Saisissez le code-barres.')
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
        audio: false,
      })
      if (stopped) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      stream.getVideoTracks().forEach((track) => track.addEventListener('ended', interrupted))
      preview.addEventListener('error', interrupted)
      preview.srcObject = stream
      timer = window.setTimeout(interrupted, 10000)
      await preview.play()
      clearTimeout(timer)
      if (stopped) return
      setMessage('Alignez le code-barres sur la ligne, chiffres en bas.')
      const canvas = document.createElement('canvas')
      canvas.height = 9
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return interrupted()
      const deadline = Date.now() + 30000
      const scan = () => {
        if (stopped || !ctx) return
        if (Date.now() > deadline)
          return failed('Code non reconnu. Rapprochez le produit ou saisissez le code.')
        try {
          const code = readFrame(preview, ctx)
          if (code) {
            close()
            onCode(code)
            return
          }
        } catch {
          return interrupted()
        }
        timer = window.setTimeout(scan, 150)
      }
      scan()
    } catch (e) {
      failed(
        e instanceof DOMException && e.name === 'NotAllowedError'
          ? 'Accès refusé. Autorisez la caméra dans le navigateur ou saisissez le code.'
          : 'Impossible d’ouvrir la caméra. Réessayez ou saisissez le code.',
      )
    }
  }
  return (
    <>
      <button className="quiet" type="button" aria-haspopup="dialog" onClick={start}>
        <ScanBarcode aria-hidden="true" />
        Scanner un code-barres
      </button>
      <dialog ref={dialog} className="lib-scanner" aria-label="Scanner un code-barres" onCancel={close}>
        <div className="scanner-preview" hidden={!!error}>
          <video ref={video} muted playsInline aria-label="Aperçu de la caméra" />
        </div>
        {error ? <p role="alert">{error}</p> : <p role="status">{message}</p>}
        <div className="scanner-actions">
          {error && (
            <button type="button" onClick={start}>
              Réessayer
            </button>
          )}
          <button
            type="button"
            className="quiet"
            onClick={() => {
              close()
              manual()
            }}
          >
            Saisir le code
          </button>
          <button type="button" className="quiet" onClick={close}>
            Annuler
          </button>
        </div>
      </dialog>
    </>
  )
}
