import { planRecovery } from './gap-recovery-planner';
export function summarizeRecovery(input: unknown) {
  const plan = planRecovery(input);
  const bySymbol = new Map<string, {symbol:string; slots:number; groups:number; priority:number}>();
  for (const g of plan.groups) {
    if (g.status === 'POTENTIAL_SESSION_CLOSED') continue;
    const row = bySymbol.get(g.symbol) ?? {symbol:g.symbol, slots:0, groups:0, priority:g.priority};
    row.slots += g.slots; row.groups++; row.priority = Math.min(row.priority,g.priority);
    bySymbol.set(g.symbol,row);
  }
  return {version:'5.8.4',mode:plan.mode,executionAllowed:false,sourceFrom:plan.sourceFrom,sourceTo:plan.sourceTo,
    providerCalendarVerified:plan.providerCalendarVerified,scope:plan.scope,totals:plan.totals,groupCount:plan.groupCount,
    ranking:[...bySymbol.values()].sort((a,b)=>a.priority-b.priority||b.slots-a.slots||a.symbol.localeCompare(b.symbol))};
}
