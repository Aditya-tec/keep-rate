export interface BudgetGroup {
  label: string;
  pages: number;
  bytes: number;
  requests: number;
  maxBytes: number;
  maxRequests: number | undefined;
}
export function htmlFiles(dist: string, relative?: string): string[];
export function checkBudgets(dist: string): { groups: BudgetGroup[]; errors: string[] };
