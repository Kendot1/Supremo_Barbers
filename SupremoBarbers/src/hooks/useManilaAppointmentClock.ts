import { useEffect, useState } from "react";
import { millisecondsToNextMinute } from "../utils/appointmentSchedule";

/** Presentation clock only: keeps next-visit/day cards current at minute
 * boundaries, after a sleeping tab returns, and after a focus change. */
export function useManilaAppointmentClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (timer !== undefined) clearTimeout(timer);
      const epoch = Date.now();
      setNow(epoch);
      timer = setTimeout(refresh, millisecondsToNextMinute(epoch));
    };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return now;
}
