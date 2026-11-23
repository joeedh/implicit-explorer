import { UI_FACE, themeVars } from "../../theme/theme.js";

/** A button of a question. */
export interface ModalButton<T> {
  label: string;
  value: T;
  /** Tooltip. */
  description: string;
}

/** How many dialogs are open; while there are any, the app gets no keys. */
let open = 0;

/** Whether a dialog has the app's input. */
export function modalOpen(): boolean {
  return open > 0;
}

function makeDialog(): HTMLDialogElement {
  const d = document.createElement("dialog");
  d.className = "app-modal";
  Object.assign(d.style, {
    background: themeVars.surface,
    color: themeVars.text,
    font: `14px ${UI_FACE}`,
    border: `1px solid ${themeVars.hairline}`,
    borderRadius: "6px",
    padding: "18px 20px",
    maxWidth: "440px",
  });
  return d;
}

function makeButton(label: string, description: string, primary: boolean): HTMLButtonElement {
  const b = document.createElement("button");
  b.textContent = label;
  b.title = description;
  Object.assign(b.style, {
    font: "inherit",
    color: primary ? themeVars.textOnAccent : themeVars.text,
    background: primary ? themeVars.accent : themeVars.raised,
    border: "none",
    borderRadius: "4px",
    padding: "6px 14px",
    cursor: "pointer",
  });
  return b;
}

/**
 * Asks a question in a modal dialog. The first button is the default one. Escape and anything
 * else that closes it without a button count as `otherwise`.
 */
export function ask<T>(text: string, buttons: ModalButton<T>[], otherwise: T): Promise<T> {
  return new Promise((resolve) => {
    const d = makeDialog();
    const p = document.createElement("p");
    p.textContent = text;
    p.style.margin = "0 0 16px 0";
    p.style.lineHeight = "1.45";
    d.appendChild(p);
    const row = document.createElement("div");
    Object.assign(row.style, { display: "flex", gap: "8px", justifyContent: "flex-end" });
    let answer = otherwise;
    buttons.forEach((def, i) => {
      const b = makeButton(def.label, def.description, i === 0);
      b.addEventListener("click", () => {
        answer = def.value;
        d.close();
      });
      row.appendChild(b);
    });
    d.appendChild(row);
    // one at a time is shown: a question hides the waiting dialog that's under it
    const under = [...document.querySelectorAll<HTMLElement>("dialog.app-modal")];
    under.forEach((u) => (u.style.visibility = "hidden"));
    d.addEventListener("close", () => {
      open--;
      d.remove();
      under.forEach((u) => (u.style.visibility = ""));
      resolve(answer);
    });
    document.body.appendChild(d);
    open++;
    d.showModal();
    (row.firstElementChild as HTMLButtonElement).focus();
  });
}

/**
 * Keeps input from the app while something runs. The dialog shows itself, with a Cancel
 * button, only if that takes a while. Returns the function that ends it.
 */
export function block(onCancel: () => void): () => void {
  const d = makeDialog();
  d.style.opacity = "0";
  const p = document.createElement("p");
  p.textContent = "Waiting…";
  p.style.margin = "0 0 12px 0";
  const cancel = makeButton("Cancel", "Stop waiting and leave the document as it is", false);
  cancel.addEventListener("click", onCancel);
  d.append(p, cancel);
  d.addEventListener("cancel", (e) => {
    e.preventDefault();
    onCancel();
  });
  document.body.appendChild(d);
  open++;
  d.showModal();
  const show = setTimeout(() => (d.style.opacity = "1"), 800);
  let ended = false;
  return () => {
    if (!ended) {
      ended = true;
      clearTimeout(show);
      open--;
      d.close();
      d.remove();
    }
  };
}
