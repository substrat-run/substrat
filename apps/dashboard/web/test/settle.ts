import { act } from 'react';

/** A live read is asked for a tick after its view is drawn, and one that fails is tried twice more. */
export const settle = async (): Promise<void> => {
  for (let n = 0; n < 10; n++) await act(async () => await new Promise((r) => setTimeout(r, 0)));
};
