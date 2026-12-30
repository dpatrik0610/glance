type WebView = EventTarget & {
  postMessageWithAdditionalObjects(message: string, files: File[]): void;
};

export function sendFolders(files: File[]) {
  const view = (window as Window & { chrome?: { webview?: WebView } }).chrome?.webview;
  const fallback = "Folder drop unavailable. Click the card to choose a folder.";
  if (!view?.postMessageWithAdditionalObjects) throw new Error(fallback);
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      view.removeEventListener("message", ready);
      reject(new Error(fallback));
    }, 3000);
    const ready = (event: Event) => {
      if ((event as MessageEvent).data !== "compare-drop-ready") return;
      window.clearTimeout(timer);
      view.removeEventListener("message", ready);
      resolve();
    };
    view.addEventListener("message", ready);
    // Wry reads the message as a string before our WebView2 handler sees the files.
    view.postMessageWithAdditionalObjects("compare-folders", files);
  });
}

