/** Small helpers to build elements; text is always set as text, never as markup. */

type Child = Node | string | null | undefined;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number | boolean | null | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children.filter((c): c is Node | string => c !== null && c !== undefined));
  return element;
}

export function button(
  label: string,
  onClick: () => void,
  attributes: Record<string, string | boolean | null> = {},
  text = label,
): HTMLButtonElement {
  const element = el(
    "button",
    {
      type: "button",
      class: "btn secondary small",
      ...(text === label ? {} : { "aria-label": label, title: label }),
      ...attributes,
    },
    text,
  );
  element.addEventListener("click", onClick);
  return element;
}

/** `1:04.25`; hours only when there are any. */
export function clock(seconds: number, digits = 0): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const whole = Math.floor(safe);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  const part = digits ? `.${(safe - whole).toFixed(digits).slice(2, 2 + digits)}` : "";
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}${part}` : `${m}:${s}${part}`;
}

export const fill = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
