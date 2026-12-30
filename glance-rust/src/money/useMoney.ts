import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { MoneyData } from "./money";

export function useMoney(active: boolean) {
  const [data, setData] = useState<MoneyData>();
  const [error, setError] = useState("");
  const current = useRef<MoneyData | undefined>(undefined);
  const writing = useRef(false);

  useEffect(() => {
    if (!active || data || error) return;
    if (!isTauri()) {
      setError("Open the desktop app to use Money.");
      return;
    }
    let disposed = false;
    void invoke<MoneyData>("money_load").then(result => {
      if (!disposed) {
        current.current = result;
        setData(result);
      }
    }, reason => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; };
  }, [active, data, error]);

  async function save(next: MoneyData) {
    if (!data || writing.current || current.current !== data) {
      throw Error("Money changed. Check the latest values and try again.");
    }
    writing.current = true;
    try {
      await invoke("money_save", { data: next });
      current.current = next;
      setData(next);
    } finally {
      writing.current = false;
    }
  }

  return { data, save, error, retry: () => setError("") };
}

export type MoneyState = ReturnType<typeof useMoney>;
