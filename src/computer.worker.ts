import { decide, type Decision } from './computer';

self.onmessage = ({ data }: MessageEvent<Decision>) => {
  const action = decide(data);
  // Leave the previous move and the computer's current phase readable.
  setTimeout(() => self.postMessage(action), 450);
};
