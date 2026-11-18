export type RafBatcher<T> = {
  enqueue: (value: T) => void;
  cancel: () => void;
};

export function createRafBatcher<T>(_commit: (value: T) => void): RafBatcher<T> {
  return {
    enqueue: () => {},
    cancel: () => {},
  };
}
