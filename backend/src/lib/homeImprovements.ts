/**
 * Home Improvements System
 * 
 * Tracks pool, solar panels, and remodel improvements
 */

export interface HomeImprovement {
  type: 'pool' | 'solarPanels' | 'remodel';
  installedYear: number;
  cost: number;
  annualMaintenance?: number; // For pool
  utilitiesDiscount?: number; // For solar panels (percentage)
  valueIncrease?: number; // For remodel (absolute value added)
}

/**
 * Add a pool improvement.
 */
export function addPool(
  improvements: HomeImprovement[],
  year: number,
  cost: number,
): HomeImprovement[] {
  return [
    ...improvements,
    {
      type: 'pool',
      installedYear: year,
      cost,
      annualMaintenance: 1500,
    },
  ];
}

/**
 * Add solar panels improvement.
 */
export function addSolarPanels(
  improvements: HomeImprovement[],
  year: number,
  cost: number,
): HomeImprovement[] {
  return [
    ...improvements,
    {
      type: 'solarPanels',
      installedYear: year,
      cost,
      utilitiesDiscount: 60, // 60% off utilities
    },
  ];
}

/**
 * Add a remodel improvement.
 */
export function addRemodel(
  improvements: HomeImprovement[],
  year: number,
  cost: number,
  valueIncrease: number,
): HomeImprovement[] {
  return [
    ...improvements,
    {
      type: 'remodel',
      installedYear: year,
      cost,
      valueIncrease,
    },
  ];
}

/**
 * Check if player has a specific improvement type.
 */
export function hasImprovement(
  improvements: HomeImprovement[],
  type: 'pool' | 'solarPanels' | 'remodel',
): boolean {
  return improvements.some((imp) => imp.type === type);
}

/**
 * Get total value increase from all remodels.
 */
export function getTotalRemodelValue(improvements: HomeImprovement[]): number {
  return improvements
    .filter((imp) => imp.type === 'remodel')
    .reduce((sum, imp) => sum + (imp.valueIncrease ?? 0), 0);
}

/**
 * Get annual maintenance costs from improvements.
 */
export function getAnnualMaintenanceCost(improvements: HomeImprovement[]): number {
  return improvements.reduce((sum, imp) => sum + (imp.annualMaintenance ?? 0), 0);
}

/**
 * Get utilities discount percentage from solar panels.
 */
export function getUtilitiesDiscount(improvements: HomeImprovement[]): number {
  const solar = improvements.find((imp) => imp.type === 'solarPanels');
  return solar?.utilitiesDiscount ?? 0;
}
