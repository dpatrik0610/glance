import { compareFiles } from "./compare";

self.onmessage = async ({ data: [left, right] }: MessageEvent<[File, File]>) => {
  try {
    self.postMessage(await compareFiles(left, right));
  } catch {
    self.postMessage({ summary: "Couldn’t read both files. Select them again." });
  }
};
