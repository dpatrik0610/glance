const { EyeDropper } = window as Window & {
  EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> };
};

export function ScreenPicker({ apply, setStatus, onPicking }: {
  onPicking?: (active: boolean) => void;
  apply: (hex: string) => void;
  setStatus: (status: string) => void;
}) {
  async function pick() {
    if (!EyeDropper) return;
    setStatus("Click a pixel or press Esc to cancel.");
    onPicking?.(true);
    try {
      apply((await new EyeDropper().open()).sRGBHex);
    } catch (error) {
      setStatus(error instanceof DOMException && error.name === "AbortError" ? "" : "Screen picking unavailable.");
    } finally {
      onPicking?.(false);
    }
  }

  return EyeDropper && <button className="screen-pick" onClick={pick}>Pick from screen</button>;
}
