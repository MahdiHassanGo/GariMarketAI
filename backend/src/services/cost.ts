export interface CostInputs {
  currency: string;
  monthlyRent: number;
  serviceCharge: number | null;
  estimatedMonthlyUtilities: number | null;
  securityDeposit: number | null;
  oneTimeFee: number | null;
}

export interface PropertyCostBreakdown extends CostInputs {
  minorUnitFactor: 100;
  totalMonthlyCost: number | null;
  estimatedMoveInCost: number | null;
  isIncompleteMonthlyEstimate: boolean;
  isIncompleteMoveInEstimate: boolean;
  missingCostFields: string[];
}

/** Computes canonical rental totals in integer minor units (paisa) without coercing null to 0. */
export function computePropertyCosts(input: CostInputs): PropertyCostBreakdown {
  const missingCostFields: string[] = [];
  if (input.serviceCharge === null) missingCostFields.push('serviceCharge');
  if (input.estimatedMonthlyUtilities === null) missingCostFields.push('estimatedMonthlyUtilities');
  if (input.securityDeposit === null) missingCostFields.push('securityDeposit');
  if (input.oneTimeFee === null) missingCostFields.push('oneTimeFee');

  const isIncompleteMonthlyEstimate =
    input.serviceCharge === null || input.estimatedMonthlyUtilities === null;
  const isIncompleteMoveInEstimate =
    input.serviceCharge === null || input.securityDeposit === null || input.oneTimeFee === null;

  const totalMonthlyCost = isIncompleteMonthlyEstimate
    ? null
    : input.monthlyRent + input.serviceCharge! + input.estimatedMonthlyUtilities!;

  const estimatedMoveInCost = isIncompleteMoveInEstimate
    ? null
    : input.monthlyRent + input.serviceCharge! + input.securityDeposit! + input.oneTimeFee!;

  return {
    ...input,
    minorUnitFactor: 100,
    totalMonthlyCost,
    estimatedMoveInCost,
    isIncompleteMonthlyEstimate,
    isIncompleteMoveInEstimate,
    missingCostFields,
  };
}
