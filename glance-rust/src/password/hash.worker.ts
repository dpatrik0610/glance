import { textHashes } from "./hashes";

self.onmessage = ({ data }: MessageEvent<Parameters<typeof textHashes>>) => self.postMessage(textHashes(...data));
