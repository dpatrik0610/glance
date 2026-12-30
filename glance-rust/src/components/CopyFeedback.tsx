import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../Icon";
import "./copy-feedback.css";

const feedback = new EventTarget();

export async function copyText(text: string, options?: { secret: boolean }) {
  return copyWithFeedback(async () => {
    if (options?.secret) await invoke("copy_secret", { text });
    else await navigator.clipboard.writeText(text);
  });
}

export async function copyWithFeedback(write: () => Promise<void>) {
  try {
    await write();
  } catch {
    feedback.dispatchEvent(new Event("failed"));
    return false;
  }
  feedback.dispatchEvent(new Event("copied"));
  return true;
}

export function CopyFeedback() {
  const [notice, setNotice] = useState<{ id: number; copied: boolean }>();

  useEffect(() => {
    let id = 0;
    function show(event: Event) {
      setNotice({ id: ++id, copied: event.type === "copied" });
    }
    feedback.addEventListener("copied", show);
    feedback.addEventListener("failed", show);
    return () => {
      feedback.removeEventListener("copied", show);
      feedback.removeEventListener("failed", show);
    };
  }, []);

  return (
    <div className="copy-feedback" role="status" aria-atomic="true">
      {notice && <span key={notice.id} onAnimationEnd={() => setNotice(undefined)}>
        {notice.copied ? <><Icon name="check" />Copied</> : "Couldn’t copy. Try again."}
      </span>}
    </div>
  );
}
