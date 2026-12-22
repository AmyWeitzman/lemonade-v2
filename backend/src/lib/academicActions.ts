import type { ActionRow } from './actions';

type Enrollment = { isPartTime: boolean; program: { name: string; type: string; isStem: boolean } };

export function quoteAcademicAction(action: ActionRow, enrollment?: Enrollment): ActionRow {
  if (!enrollment || !Array.isArray(action.category) || !action.category.includes('schoolwork')) return action;
  const { program, isPartTime } = enrollment;
  const effects = (action.effects ?? {}) as Record<string, unknown>;
  const lookup = (table: unknown) => {
    const entries = table as Record<string, unknown> | undefined;
    return entries?.[program.name] ?? entries?.[program.type];
  };
  const adjust = (value: number) => Math.ceil(value / (isPartTime ? 2 : 1));
  const stressValue = lookup(effects.stressByProgram) ?? effects.stress;
  const stress = typeof stressValue === 'number' ? stressValue : (stressValue as Record<string, unknown> | undefined)?.[program.isStem ? 'S' : 'H'];
  const blocks = lookup(effects.timeBlocksByProgram) ?? (action.minTimeBlocks === action.maxTimeBlocks ? action.minTimeBlocks : undefined);
  return {
    ...action,
    ...(typeof blocks === 'number' ? { minTimeBlocks: adjust(blocks), maxTimeBlocks: adjust(blocks) } : {}),
    effects: { ...effects, noProgramTimeQuote: effects.timeBlocksByProgram != null && typeof blocks !== 'number',
      ...(typeof stress === 'number' ? { stress: adjust(stress) } : {}) },
  };
}

export function academicBlockTarget(programType: string, partTime: boolean, perseverance: number, organization: number): number {
  const minimum = ({ bachelors: 30, masters: 50, professional: 50, doctorate: 70 } as Record<string, number>)[programType] ?? 0;
  const score = (perseverance + organization) / 2;
  const tier = Math.max(0, Math.min(2, Math.floor(3 * (score - minimum) / (100 - minimum))));
  const blocks = programType === 'vocational' ? 16 : (programType === 'doctorate' ? 28 : 24) - tier * 4;
  return Math.ceil(blocks / (partTime ? 2 : 1));
}
