// What is slow to load waits until somebody needs it, and is loaded once. A new server spent most of its first answer on
// the libraries of AWS, also to say that nothing had changed. One that failed is tried again by the next.
export function once<T>(load: () => Promise<T>) {
  let loaded: Promise<T> | undefined;
  return () =>
    (loaded ??= load().catch((error) => {
      loaded = undefined;
      throw error;
    }));
}
