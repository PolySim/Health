import {
  nutrients,
  type AssistedTargetPreview,
  type AssistedTargetRequest,
  type Bounds,
  type TargetModel,
} from '../contracts'
import { assistedTargets } from '../nutrition'
import { WorkspaceError } from './workspace-nutrition'

export function proposeTargets(
  input: AssistedTargetRequest,
  weight: AssistedTargetPreview['weight'],
  model: TargetModel | undefined,
  previous: Bounds,
): Omit<AssistedTargetPreview, 'revision'> {
  const { age, heightCm, sex, activityFactor, energyKcal } = input
  const result = assistedTargets({
    weightKg: weight.kg,
    age,
    heightCm,
    sex,
    ...(activityFactor ? { activityFactor } : {}),
    ...(energyKcal ? { energyKcal } : {}),
    ...(model ? { model } : {}),
  })
  if (!result.restingKcal)
    throw new WorkspaceError('Estimation de repos non applicable. Utilisez les objectifs manuels.')
  if (model?.fatPercent && !energyKcal && !activityFactor) {
    result.warnings.push(
      'Lipides en pourcentage : renseignez une énergie ou un coefficient pour proposer des grammes.',
    )
  }
  const proposed = nutrients.filter((n) => result.targets[n] !== undefined)
  const energySource = !result.targets.kcal
    ? 'unchanged'
    : energyKcal
      ? 'entered'
      : model?.proteinPerKg && model.carbsPerKg && model.fatG
        ? 'macros'
        : 'activity'
  return {
    targets: { ...previous, ...result.targets },
    proposed,
    restingKcal: result.restingKcal,
    weight,
    energySource,
    ...(model ? { model } : {}),
    warnings: result.warnings,
  }
}
