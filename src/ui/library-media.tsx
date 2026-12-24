import { useEffect, useState, type FormEvent } from 'react'

type View = 'loading' | 'empty' | 'error' | 'pending' | { url: string }
const messages: Record<number, string> = {
  400: 'Le fichier est incomplet. Sélectionnez-le de nouveau.',
  403: 'Requête refusée. Rechargez la page.',
  404: 'Photo ou fiche introuvable. Vérifiez votre connexion.',
  408: 'L’envoi a pris trop de temps. Réessayez.',
  409: 'Une photo existe déjà ou un envoi est encore en cours. Rechargez ou réessayez dans quelques instants.',
  413: 'La photo est trop volumineuse (10 Mio maximum à l’envoi).',
  415: 'Sélectionnez un fichier JPEG, PNG ou WebP valide.',
  422: 'L’image est illisible, animée ou dépasse 4 096 pixels de côté.',
}
const unavailable = 'Le service photo est indisponible. Réessayez dans un instant.'

function PhotoControls({ endpoint, name }: { endpoint: string; name: string }) {
  const [view, setView] = useState<View>('loading')
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  function refresh() {
    setView('loading')
    setRevision((value) => value + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    void (async () => {
      try {
        const response = await fetch(endpoint, {
          cache: 'no-store',
          mode: 'same-origin',
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (response.status === 404) return setView('empty')
        if (response.status === 409) return setView('pending')
        if (!response.ok || response.headers.get('content-type') !== 'image/webp') return setView('error')
        const blob = await response.blob()
        if (controller.signal.aborted) return
        url = URL.createObjectURL(blob)
        setView({ url })
      } catch {
        if (!controller.signal.aborted) setView('error')
      }
    })()
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [endpoint, revision])

  async function change(method: 'PUT' | 'DELETE', file?: File) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(endpoint, {
        method,
        cache: 'no-store',
        mode: 'same-origin',
        ...(file
          ? {
              body: file,
              headers: { 'Content-Type': file.type },
            }
          : {}),
      })
      if (
        method === 'DELETE' ? response.status === 202 || response.status === 204 : response.status === 201
      ) {
        setNotice(
          method === 'PUT'
            ? 'Photo enregistrée.'
            : response.status === 202
              ? 'Photo retirée. L’effacement du fichier a été programmé.'
              : 'Photo retirée.',
        )
        refresh()
        return
      }
      if (method === 'DELETE' || response.status === 409 || response.status === 503) refresh()
      setError(messages[response.status] ?? unavailable)
    } catch {
      refresh()
      setError(unavailable)
    } finally {
      setBusy(false)
    }
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const file = new FormData(event.currentTarget).get('photo')
    if (!(file instanceof File) || !file.size) return
    if (file.size > 10 * 1024 * 1024) return setError(messages[413] ?? unavailable)
    void change('PUT', file)
  }

  return (
    <div className="w-stack">
      {view === 'loading' && <p role="status">Chargement de la photo…</p>}
      {(view === 'error' || view === 'pending') && (
        <button type="button" disabled={busy} onClick={refresh}>
          Recharger la photo
        </button>
      )}
      {typeof view === 'object' && (
        <img
          src={view.url}
          alt={`Photo : ${name}`}
          style={{ maxWidth: '100%', maxHeight: 320, objectFit: 'contain' }}
        />
      )}
      {view === 'empty' && (
        <form className="w-stack" onSubmit={upload}>
          <label>
            Photo (JPEG, PNG ou WebP, 10 Mio max.)
            <input
              name="photo"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={busy}
              required
            />
          </label>
          <button type="submit" disabled={busy}>
            Ajouter la photo
          </button>
        </form>
      )}
      {view === 'pending' && (
        <p role="status">Opération inachevée. Rechargez la photo ou terminez sa suppression.</p>
      )}
      {(typeof view === 'object' || view === 'pending') && (
        <button type="button" disabled={busy} onClick={() => void change('DELETE')}>
          Supprimer la photo
        </button>
      )}
      {busy && <p role="status">Enregistrement…</p>}
      {notice && <p role="status">{notice}</p>}
      {(error || view === 'error') && <p role="alert">{error || unavailable}</p>}
    </div>
  )
}

export function LibraryPhoto({ kind, id, name }: { kind: 'food' | 'recipe'; id: string; name: string }) {
  const [open, setOpen] = useState(false)
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Photo</summary>
      {open && <PhotoControls endpoint={`/api/media/${kind}/${encodeURIComponent(id)}`} name={name} />}
    </details>
  )
}
