/**
 * `T` with the keys `K` made optional. Distributes over unions, so each member keeps its own shape (a plain `Omit`
 * would merge them).
 */
export type PickPartial<T, K extends keyof T> = T extends unknown ? Omit<T, K> & Partial<Pick<T, K>> : never;
