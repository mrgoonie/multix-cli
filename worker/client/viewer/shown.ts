/** One file on the screen, as viewer.ts places it. */
export interface Shown {
  stage: HTMLElement;
  tools: HTMLElement[];
  /** Gets the keyboard when the viewer opens; the stage itself without one. */
  focus?: HTMLElement;
  /** A key pressed anywhere in the viewer; true when it did something. */
  onKey?(event: KeyboardEvent): boolean;
  dispose(): void;
}
