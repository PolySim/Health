import { Brand, Cover } from './brand'
import { Eye, EyeOff, ArrowRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { authClient } from './auth-client'
import { isRegistrationMode, type RegistrationMode } from './signup-registration'

type Mode = 'login' | 'signup' | 'recover' | 'reset'

export function AuthPanel({ resetToken }: { resetToken?: string }) {
  const [mode, setMode] = useState<Mode>(resetToken ? 'reset' : 'login')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>()
  const title = {
    login: 'Votre carnet de bord',
    signup: 'Créer un compte',
    recover: 'Retrouver votre accès',
    reset: 'Nouveau mot de passe',
  }[mode]

  const [registration, setRegistration] = useState<RegistrationMode>()
  useEffect(() => {
    if (resetToken) return
    const controller = new AbortController()
    void fetch('/api/auth/registration', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) return
        const { mode } = await response.json()
        if (isRegistrationMode(mode)) setRegistration(mode)
      })
      .catch(() => {
        /* Existing users can still sign in or recover their password. */
      })
    return () => controller.abort()
  }, [resetToken])

  function change(next: Mode) {
    setVisible(false)
    setMode(next)
    setNotice(undefined)
  }

  return (
    <main className="account-page">
      <Cover />
      <section>
        <Brand />
        <h1>{title}</h1>
        <form
          onSubmit={async (event) => {
            event.preventDefault()
            const form = new FormData(event.currentTarget)
            const email = String(form.get('email') ?? '').trim()
            const password = String(form.get('password') ?? '')
            setBusy(true)
            setNotice(undefined)
            try {
              if (mode === 'signup') {
                const result = await authClient.signUp.email({
                  email,
                  password,
                  name: String(form.get('name')).trim(),
                  callbackURL: '/',
                  ...(registration === 'invite'
                    ? { invitationCode: String(form.get('invitationCode') ?? '').trim() }
                    : {}),
                })
                if (result.error)
                  setNotice({
                    error: true,
                    text: 'Inscription indisponible. Vérifiez les informations ou contactez le responsable de cette instance.',
                  })
                else {
                  change('login')
                  setNotice({
                    text: 'Vérifiez votre boîte mail pour confirmer votre adresse avant de vous connecter.',
                  })
                }
              } else if (mode === 'recover') {
                const result = await authClient.requestPasswordReset({
                  email,
                  redirectTo: window.location.origin + '/reset',
                })
                setNotice(
                  result.error
                    ? { error: true, text: 'Demande indisponible. Réessayez plus tard.' }
                    : { text: 'Si un compte est associé à cette adresse, un lien vous sera envoyé.' },
                )
              } else if (mode === 'reset') {
                const result = await authClient.resetPassword({
                  token: resetToken ?? '',
                  newPassword: password,
                })
                if (result.error)
                  setNotice({
                    error: true,
                    text: 'Lien expiré ou mot de passe invalide. Demandez un nouveau lien.',
                  })
                else window.location.replace('/')
              } else {
                const result = await authClient.signIn.email({ email, password })
                if (result.error)
                  setNotice({
                    error: true,
                    text: 'Connexion impossible. Vérifiez vos identifiants et que votre adresse a été confirmée.',
                  })
                else window.location.replace('/')
              }
            } catch {
              setNotice({ error: true, text: 'Connexion au serveur impossible. Réessayez.' })
            } finally {
              setBusy(false)
            }
          }}
        >
          {mode === 'signup' && (
            <label>
              Prénom ou pseudonyme
              <input name="name" autoComplete="nickname" required maxLength={120} />
            </label>
          )}
          {mode === 'signup' && registration === 'invite' && (
            <label>
              Code d’invitation
              <input
                name="invitationCode"
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                minLength={43}
                maxLength={43}
              />
            </label>
          )}
          {mode !== 'reset' && (
            <label>
              Adresse courriel
              <input name="email" autoComplete="email" type="email" required maxLength={254} />
            </label>
          )}
          {mode !== 'recover' && (
            <div className="password-control">
              <label htmlFor="password">Mot de passe</label>
              <span className="password-field">
                <input
                  key={mode}
                  id="password"
                  name="password"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  type={visible ? 'text' : 'password'}
                  required
                  minLength={mode === 'login' ? 1 : 12}
                  maxLength={128}
                />
                <button
                  type="button"
                  aria-label={visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? <EyeOff /> : <Eye />}
                </button>
              </span>
              {mode !== 'login' && <small>12 caractères minimum</small>}
            </div>
          )}
          <button type="submit" disabled={busy}>
            {busy
              ? 'En cours…'
              : {
                  login: 'Se connecter',
                  signup: 'Créer mon compte',
                  recover: 'Envoyer un lien',
                  reset: 'Enregistrer le mot de passe',
                }[mode]}
            <ArrowRight aria-hidden="true" />
          </button>
        </form>
        {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
        {mode === 'login' ? (
          <div className="account-links">
            {(registration === 'open' || registration === 'invite') && (
              <button onClick={() => change('signup')}>Créer un compte</button>
            )}
            <button onClick={() => change('recover')}>Mot de passe oublié</button>
          </div>
        ) : (
          <button onClick={() => (mode === 'reset' ? window.location.replace('/') : change('login'))}>
            Revenir à la connexion
          </button>
        )}
      </section>
    </main>
  )
}
