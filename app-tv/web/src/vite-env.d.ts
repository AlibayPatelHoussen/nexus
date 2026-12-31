/// <reference types="vite/client" />

interface ObjectConstructor {
  /** Given by old.ts where it is not there */
  assign(to: object, ...from: unknown[]): object
}
