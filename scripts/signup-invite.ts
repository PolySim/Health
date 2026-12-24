import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import pg from 'pg'
import {
  defaultInviteHours,
  maxInviteHours,
  mintSignupInvitation,
  signupInvitationStatus,
} from '../src/server/signup-invitation.server'

async function run() {
  const [action, argument, ...extra] = process.argv.slice(2)
  const hours = argument === undefined ? defaultInviteHours : Number(argument)
  if (extra.length || (action === 'status' && !argument) || (action !== 'status' && action !== 'mint')) {
    console.error('Usage : pnpm signup-invite mint [heures] | status <identifiant>')
    return 1
  }
  if (action === 'mint' && (!stdin.isTTY || !stdout.isTTY)) {
    console.error('Un terminal privé est requis pour émettre une invitation.')
    return 1
  }
  if (action === 'mint' && (!Number.isInteger(hours) || hours < 1 || hours > maxInviteHours)) {
    console.error(`Durée invalide : 1 à ${maxInviteHours} heures.`)
    return 1
  }
  const connectionString = process.env.INVITE_OPERATOR_DATABASE_URL
  if (!connectionString) {
    console.error('INVITE_OPERATOR_DATABASE_URL est requis.')
    return 1
  }
  const db = new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 5000 })
  db.on('error', () => console.error('Connexion opérateur indisponible.'))
  try {
    if (action === 'status' && argument) {
      console.log(await signupInvitationStatus(db, argument))
      return 0
    }
    const prompt = createInterface({ input: stdin, output: stdout })
    let email: string
    try {
      email = await prompt.question('Adresse du destinataire : ')
    } finally {
      prompt.close()
    }
    const invite = await mintSignupInvitation(db, email, hours)
    if (!invite) {
      console.error('Adresse invalide.')
      return 1
    }
    // One intentional delivery to the operator's terminal, not an application log.
    stdout.write(
      `Identifiant : ${invite.id}\nExpire (UTC) : ${invite.expiresAt.toISOString()}\nCode à transmettre : ${invite.code}\n`,
    )
    return 0
  } finally {
    await db.end()
  }
}

try {
  process.exitCode = await run()
} catch {
  console.error('Opération indisponible. Vérifiez la connexion et la migration 012.')
  process.exitCode = 1
}
