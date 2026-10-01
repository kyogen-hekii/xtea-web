/** Wall-clock budget for one guest script step. XTEA_SCRIPT_BUDGET_MS widens it for loaded test runs only. */
export const SCRIPT_STEP_BUDGET_MS = Number(process.env.XTEA_SCRIPT_BUDGET_MS) || 750;
