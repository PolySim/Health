function loopbackOrigin(variable: string, fallback: string) {
  const url = new URL(process.env[variable] ?? fallback)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.href !== `${url.origin}/`
  ) {
    throw new Error(`${variable} doit être une origine loopback sans identifiants.`)
  }
  return url.origin
}

export const appOrigin = loopbackOrigin('PLAYWRIGHT_BASE_URL', 'http://127.0.0.1:3121')
export const mailpitOrigin = loopbackOrigin('PLAYWRIGHT_MAILPIT_URL', 'http://127.0.0.1:5825')
