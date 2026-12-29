// One line per event. The tag says which service is talking: [SAGA], [FLIGHT], ...
export function log(tag: string, message: string): void {
  if (process.env.LOG === 'off') return;
  const time = new Date().toISOString().slice(11, 23);
  console.log(`${time} [${tag}] ${message}`);
}

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
