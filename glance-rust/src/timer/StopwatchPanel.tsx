import { Reading, useWatch } from "./Watch";
import { formatTime } from "./stopwatch";

export function Stopwatch() {
  const { watch, act, saved } = useWatch();
  const { laps, started, accumulated } = watch;
  return (
    <section className="stopwatch" aria-label="Stopwatch">
      <h2>Stopwatch</h2>
      <Reading />
      <div className="watch-actions">
        <button className="primary" onClick={() => act("toggle")}>
          {started !== null ? "Stop" : accumulated || laps.length ? "Resume" : "Start"}
        </button>
        <button disabled={started === null} onClick={() => act("lap")}>Lap</button>
        <button disabled={started === null && !accumulated && !laps.length} onClick={() => act("reset")}>Reset</button>
      </div>
      {!saved && <p role="alert">Couldn’t save the stopwatch. Changes may be lost on exit.</p>}
      {laps.length > 0 && (
        <div className="watch-laps"><table aria-label="Laps">
          <thead><tr><th>Lap</th><th>Split</th><th>Total</th></tr></thead>
          <tbody>{laps.map((_, index) => {
            const i = laps.length - index - 1;
            return (
              <tr key={i}>
                <th scope="row">{i + 1}</th>
                <td>{formatTime(laps[i] - (laps[i - 1] ?? 0))}</td>
                <td>{formatTime(laps[i])}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
    </section>
  );
}
