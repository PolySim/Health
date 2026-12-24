export const registrationModes = ['open', 'closed', 'invite'] as const
export type RegistrationMode = (typeof registrationModes)[number]

export function isRegistrationMode(value: unknown): value is RegistrationMode {
  return registrationModes.some((mode) => mode === value)
}
