/**
 * In-page interaction recorder (instructions §12, Phase 4).
 *
 * This module is serialized into the page by Playwright (`addInitScript` +
 * `exposeBinding`), so the init function MUST be fully self-contained: no
 * module-scope references, no imports. It captures the QA's real interactions
 * (clicks, field edits, form submissions) with enough semantic identity to
 * propose strict locator candidates, and forwards each event to Node through
 * the exposed binding `window.__sentinelqaRecordEvent`.
 *
 * Noise is filtered in-page: only interactions with genuinely interactive
 * elements are reported; keystroke `input` events are emitted but the Node
 * side coalesces them into a single `fill`/`select` action.
 */

/** Semantic identity of a recorded event target (subset of the snapshot). */
export interface RecordedElement {
  tag: string;
  role: string | null;
  accessibleName: string | null;
  testId: string | null;
  id: string | null;
  name: string | null;
  type: string | null;
  placeholder: string | null;
  text: string | null;
  value: string | null;
  checked: boolean | null;
  disabled: boolean;
  href: string | null;
  /** Ancestor <form> action (if any) for structural context. */
  formAction: string | null;
  attributes: Record<string, string>;
}

export interface RecordedFormContext {
  action: string | null;
  method: string | null;
  name: string | null;
  fields: RecordedElement[];
}

export type RecordedDomEvent =
  | {
      kind: "click";
      element: RecordedElement;
      button: number;
      modifiers: { alt: boolean; control: boolean; meta: boolean; shift: boolean };
      url: string;
      at: string;
    }
  | {
      kind: "input";
      element: RecordedElement;
      value: string;
      url: string;
      at: string;
    }
  | {
      kind: "change";
      element: RecordedElement;
      value: string;
      checked: boolean | null;
      url: string;
      at: string;
    }
  | {
      kind: "submit";
      form: RecordedFormContext;
      url: string;
      at: string;
    };

/**
 * The init-script installed in the page. Self-contained by contract.
 * Installed once per document (idempotent guard) and re-installed on every
 * navigation by Playwright's addInitScript.
 */
export function sentinelqaRecorderInit(): void {
  const w = window as unknown as Record<string, unknown>;
  if (w["__sentinelqaRecorderInstalled"] === true) return;
  w["__sentinelqaRecorderInstalled"] = true;

  const send = (payload: unknown): void => {
    const binding = (window as unknown as Record<string, unknown>)["__sentinelqaRecordEvent"];
    if (typeof binding === "function") {
      try {
        (binding as (value: unknown) => void)(payload);
      } catch {
        // binding may be torn down mid-navigation; never break the page
      }
    }
  };

  const now = (): string => new Date().toISOString();

  // -- compact semantic capture (self-contained) ---------------------------

  const INTERACTIVE_SELECTOR = [
    "a[href]",
    "button",
    "input",
    "select",
    "textarea",
    "summary",
    "label[for]",
    "[role='button']",
    "[role='link']",
    "[role='checkbox']",
    "[role='radio']",
    "[role='tab']",
    "[role='menuitem']",
    "[role='option']",
    "[role='switch']",
    "[onclick]",
    "[tabindex]",
    "[contenteditable='true']",
  ].join(",");

  function isInteractive(el: Element | null): boolean {
    if (el === null) return false;
    if (typeof el.closest !== "function") return false;
    return el.closest(INTERACTIVE_SELECTOR) !== null;
  }

  function implicitRole(el: Element): string | null {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    switch (tag) {
      case "a":
        return el.hasAttribute("href") ? "link" : null;
      case "button":
        return "button";
      case "input":
        if (type === "button" || type === "submit" || type === "reset" || type === "image") return "button";
        if (type === "checkbox") return "checkbox";
        if (type === "radio") return "radio";
        if (type === "range") return "slider";
        if (type === "number") return "spinbutton";
        if (type === "search") return "searchbox";
        return "textbox";
      case "select": {
        const select = el as HTMLSelectElement;
        return select.multiple || select.size > 1 ? "listbox" : "combobox";
      }
      case "textarea":
        return "textbox";
      case "summary":
        return "button";
      default: {
        const explicit = el.getAttribute("role");
        return explicit !== null && explicit.trim() !== "" ? explicit.trim() : null;
      }
    }
  }

  function computeRole(el: Element): string | null {
    const explicit = el.getAttribute("role");
    if (explicit !== null && explicit.trim() !== "") return explicit.trim();
    return implicitRole(el);
  }

  function computeAccessibleName(el: Element): string | null {
    const doc = el.ownerDocument;
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel !== null && ariaLabel.trim() !== "") return ariaLabel.trim();

    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy !== null && labelledBy.trim() !== "") {
      const parts: string[] = [];
      for (const id of labelledBy.split(/\s+/)) {
        const target = id !== "" ? doc.getElementById(id) : null;
        if (target !== null && target.textContent !== null && target.textContent.trim() !== "") {
          parts.push(target.textContent.trim());
        }
      }
      if (parts.length > 0) return parts.join(" ");
    }

    const id = el.getAttribute("id");
    if (id !== null && id !== "" && typeof (window as unknown as { CSS?: { escape?: (v: string) => string } }).CSS?.escape === "function") {
      try {
        const cssEscape = (window as unknown as { CSS: { escape: (v: string) => string } }).CSS.escape;
        const label = doc.querySelector("label[for=\"" + cssEscape(id) + "\"]");
        if (label !== null && label.textContent !== null && label.textContent.trim() !== "") {
          return label.textContent.trim();
        }
      } catch {
        // invalid id — fall through
      }
    }

    const wrapping = typeof el.closest === "function" ? el.closest("label") : null;
    if (wrapping !== null && wrapping.textContent !== null && wrapping.textContent.trim() !== "") {
      return wrapping.textContent.trim();
    }

    const title = el.getAttribute("title");
    if (title !== null && title.trim() !== "") return title.trim();

    const tag = el.tagName.toLowerCase();
    if (tag === "img") {
      const alt = el.getAttribute("alt");
      if (alt !== null && alt.trim() !== "") return alt.trim();
    }
    const placeholder = el.getAttribute("placeholder");
    if (placeholder !== null && placeholder.trim() !== "") return placeholder.trim();

    if (["button", "a", "summary", "option"].indexOf(tag) !== -1) {
      const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
      if (text !== "") return text.length > 120 ? `${text.slice(0, 120)}…` : text;
    }
    return null;
  }

  function captureElement(el: Element): RecordedElement {
    const tag = el.tagName.toLowerCase();
    const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
    const attributes: Record<string, string> = {};
    for (const attribute of Array.from(el.attributes)) {
      if (
        ["id", "name", "type", "placeholder", "href", "title", "alt", "role", "required", "disabled"].indexOf(
          attribute.name,
        ) !== -1 ||
        attribute.name.startsWith("data-") ||
        attribute.name.startsWith("aria-")
      ) {
        attributes[attribute.name] = attribute.value;
      }
    }
    const form = typeof el.closest === "function" ? (el.closest("form") as HTMLFormElement | null) : null;
    let value: string | null = null;
    if (tag === "input" || tag === "textarea") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (type !== "checkbox" && type !== "radio") {
        value = (el as HTMLInputElement | HTMLTextAreaElement).value ?? "";
      }
    } else if (tag === "select") {
      const select = el as HTMLSelectElement;
      value = select.selectedOptions.length > 0 ? select.selectedOptions[0]!.value : null;
    }
    let checked: boolean | null = null;
    if (tag === "input") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "checkbox" || type === "radio") checked = (el as HTMLInputElement).checked;
    }
    return {
      tag,
      role: computeRole(el),
      accessibleName: computeAccessibleName(el),
      testId: el.getAttribute("data-testid"),
      id: el.getAttribute("id"),
      name: el.getAttribute("name"),
      type: el.getAttribute("type"),
      placeholder: el.getAttribute("placeholder"),
      text: text === "" ? null : text.length > 160 ? `${text.slice(0, 160)}…` : text,
      value,
      checked,
      disabled: (el as HTMLButtonElement).disabled === true || el.hasAttribute("disabled"),
      href: el.getAttribute("href"),
      formAction: form === null ? null : form.getAttribute("action"),
      attributes,
    };
  }

  function captureForm(form: HTMLFormElement): RecordedFormContext {
    const fields: RecordedElement[] = [];
    for (const field of Array.from(form.querySelectorAll("input,select,textarea"))) {
      const type = (field.getAttribute("type") || "").toLowerCase();
      if (field.tagName.toLowerCase() === "input" && (type === "hidden" || type === "submit" || type === "button")) {
        continue;
      }
      fields.push(captureElement(field));
    }
    return { action: form.getAttribute("action"), method: form.getAttribute("method"), name: form.getAttribute("name"), fields };
  }

  // -- listeners (capture phase) -------------------------------------------

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target as Element | null;
      if (!isInteractive(target)) return;
      const el = (target as Element).closest(INTERACTIVE_SELECTOR) as Element | null;
      if (el === null) return;
      send({
        kind: "click",
        element: captureElement(el),
        button: (event as MouseEvent).button,
        modifiers: {
          alt: (event as MouseEvent).altKey,
          control: (event as MouseEvent).ctrlKey,
          meta: (event as MouseEvent).metaKey,
          shift: (event as MouseEvent).shiftKey,
        },
        url: location.href,
        at: now(),
      });
    },
    true,
  );

  document.addEventListener(
    "change",
    (event) => {
      const target = event.target as Element | null;
      if (target === null) return;
      const tag = target.tagName.toLowerCase();
      if (tag !== "input" && tag !== "select" && tag !== "textarea") return;
      const type = (target.getAttribute("type") || "").toLowerCase();
      let checked: boolean | null = null;
      let value = "";
      if (tag === "input" && (type === "checkbox" || type === "radio")) {
        checked = (target as HTMLInputElement).checked;
        value = (target as HTMLInputElement).value;
      } else {
        value = (target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value ?? "";
      }
      send({ kind: "change", element: captureElement(target), value, checked, url: location.href, at: now() });
    },
    true,
  );

  document.addEventListener(
    "input",
    (event) => {
      const target = event.target as Element | null;
      if (target === null) return;
      const tag = target.tagName.toLowerCase();
      if (tag !== "input" && tag !== "textarea") return;
      const type = (target.getAttribute("type") || "").toLowerCase();
      if (type === "checkbox" || type === "radio" || type === "submit" || type === "button") return;
      send({
        kind: "input",
        element: captureElement(target),
        value: (target as HTMLInputElement | HTMLTextAreaElement).value ?? "",
        url: location.href,
        at: now(),
      });
    },
    true,
  );

  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target as HTMLFormElement | null;
      if (form === null) return;
      send({ kind: "submit", form: captureForm(form), url: location.href, at: now() });
    },
    true,
  );
}
