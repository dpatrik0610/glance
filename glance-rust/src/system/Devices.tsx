export function UsageMeter({ used, total }: { used: number; total: number }) {
  return <div className="meter" aria-hidden="true"><div style={{ width: (100 * used / total) + "%" }} /></div>;
}
