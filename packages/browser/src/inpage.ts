/**
 * Self-contained in-page collector used by Playwright `evaluate`.
 *
 * IMPORTANT: Playwright serializes this function's source — it must never
 * reference module-scope identifiers. All helpers live inside.
 *
 * Modes:
 *  - "snapshot": collects every interactive/semantic element of the document.
 *  - "identity": returns { role, accessibleName } of the passed element
 *    (used by locator identity validation via locator.first().evaluate).
 *
 * Calling conventions:
 *  - page.evaluate(collectSemanticData, options)      -> (options)
 *  - locator.evaluate(collectSemanticData, options)  -> (element, options)
 */

export interface CollectOptions {
  mode: "snapshot" | "identity" | "observe";
  maxElements?: number;
}

export function collectSemanticData(first: unknown, second?: unknown): unknown {
  const isOptions = (value: unknown): boolean =>
    typeof value === "object" && value !== null && typeof (value as { mode?: unknown }).mode === "string";

  const options: CollectOptions = isOptions(first) ? (first as CollectOptions) : (second as CollectOptions);
  const element: Element | null = isOptions(first) ? null : (first as Element | null);

  // -- helpers (self-contained) ------------------------------------------------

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
      case "img":
        return "img";
      case "table":
        return "table";
      case "dialog":
        return "dialog";
      case "form":
        return "form";
      case "nav":
        return "navigation";
      case "main":
        return "main";
      case "option":
        return "option";
      case "label":
        return "label";
      case "summary":
        return "button";
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        return "heading";
      default:
        return null;
    }
  }

  function computeRole(el: Element): string | null {
    const explicit = el.getAttribute("role");
    if (explicit !== null && explicit.trim() !== "") return explicit.trim();
    return implicitRole(el);
  }

  function computeAccessibleName(el: Element): string | null {
    const doc = el.ownerDocument;
    const win = doc.defaultView;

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
    if (id !== null && id !== "" && win !== null) {
      try {
        const label = doc.querySelector("label[for=\"" + win.CSS.escape(id) + "\"]");
        if (label !== null && label.textContent !== null && label.textContent.trim() !== "") {
          return label.textContent.trim();
        }
      } catch {
        // invalid id for CSS — fall through
      }
    }

    const wrappingLabel = typeof el.closest === "function" ? el.closest("label") : null;
    if (wrappingLabel !== null && wrappingLabel.textContent !== null && wrappingLabel.textContent.trim() !== "") {
      return wrappingLabel.textContent.trim();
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

    if (["button", "a", "summary", "h1", "h2", "h3", "h4", "h5", "h6", "option"].indexOf(tag) !== -1) {
      const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
      if (text !== "") return text.length > 120 ? `${text.slice(0, 120)}…` : text;
    }

    return null;
  }

  function isVisible(el: Element): boolean {
    if (el.getClientRects().length === 0) return false;
    const win = el.ownerDocument.defaultView;
    if (win !== null) {
      const style = win.getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") return false;
    }
    return true;
  }

  function computeValue(el: Element): string | null {
    const tag = el.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "checkbox" || type === "radio") return null;
      const value = (el as HTMLInputElement | HTMLTextAreaElement).value ?? "";
      return value.length > 200 ? `${value.slice(0, 200)}…` : value;
    }
    if (tag === "select") {
      const select = el as HTMLSelectElement;
      if (select.selectedOptions.length > 0) return select.selectedOptions[0]!.value;
    }
    return null;
  }

  function computeChecked(el: Element): boolean | null {
    const tag = el.tagName.toLowerCase();
    if (tag === "input") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "checkbox" || type === "radio") return (el as HTMLInputElement).checked;
    }
    return null;
  }

  function collectAttributes(el: Element): Record<string, string> {
    const result: Record<string, string> = {};
    const fixed = ["id", "name", "type", "placeholder", "href", "title", "alt", "role", "required", "disabled"];
    for (const attribute of fixed) {
      const value = el.getAttribute(attribute);
      if (value !== null) result[attribute] = value;
    }
    for (const attribute of Array.from(el.attributes)) {
      if (attribute.name.startsWith("data-") || attribute.name.startsWith("aria-")) {
        result[attribute.name] = attribute.value;
      }
    }
    return result;
  }

  function captureElement(el: Element, index: number): Record<string, unknown> {
    const rect = el.getBoundingClientRect();
    const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
    return {
      key: `el_${index}`,
      tag: el.tagName.toLowerCase(),
      role: computeRole(el),
      accessibleName: computeAccessibleName(el),
      testId: el.getAttribute("data-testid"),
      id: el.getAttribute("id"),
      name: el.getAttribute("name"),
      type: el.getAttribute("type"),
      placeholder: el.getAttribute("placeholder"),
      text: text === "" ? null : text.length > 160 ? `${text.slice(0, 160)}…` : text,
      value: computeValue(el),
      checked: computeChecked(el),
      disabled: (el as HTMLButtonElement).disabled === true || el.hasAttribute("disabled"),
      visible: isVisible(el),
      href: el.getAttribute("href"),
      box: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      attributes: collectAttributes(el),
    };
  }

  // -- modes ---------------------------------------------------------------------

  if (options.mode === "identity") {
    if (element === null) {
      throw new Error("identity mode requires an element");
    }
    return { role: computeRole(element), accessibleName: computeAccessibleName(element) };
  }

  const maxElements = options.maxElements ?? 400;
  const selector = [
    "a[href]",
    "button",
    "input",
    "select",
    "textarea",
    "summary",
    "dialog",
    "form",
    "[role]",
    "[data-testid]",
    "[onclick]",
    "[tabindex]",
    "[contenteditable='true']",
    "label[for]",
    "[aria-label]",
    "[aria-labelledby]",
  ].join(",");

  const candidates = Array.from(document.querySelectorAll(selector));
  const keyByElement = new Map<Element, string>();
  const elements: Record<string, unknown>[] = [];
  for (const candidate of candidates) {
    if (elements.length >= maxElements) break;
    if (!isVisible(candidate)) continue;
    const type = (candidate.getAttribute("type") || "").toLowerCase();
    if (candidate.tagName.toLowerCase() === "input" && type === "hidden") continue;
    keyByElement.set(candidate, `el_${elements.length}`);
    elements.push(captureElement(candidate, elements.length));
  }

  if (options.mode === "snapshot") return elements;

  // -- "observe" mode: headings + form structures on top of the elements ----

  const headings: string[] = [];
  for (const heading of Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6"))) {
    if (!isVisible(heading)) continue;
    const text = (heading.textContent ?? "").trim().replace(/\s+/g, " ");
    if (text !== "") headings.push(text.length > 200 ? `${text.slice(0, 200)}…` : text);
  }

  function labelForField(field: Element): string | null {
    const fieldId = field.getAttribute("id");
    if (fieldId !== null && fieldId !== "") {
      try {
        const label = document.querySelector("label[for=\"" + window.CSS.escape(fieldId) + "\"]");
        if (label !== null && label.textContent !== null && label.textContent.trim() !== "") {
          return label.textContent.trim();
        }
      } catch {
        // invalid id for CSS — fall through
      }
    }
    const wrapping = typeof field.closest === "function" ? field.closest("label") : null;
    if (wrapping !== null && wrapping.textContent !== null && wrapping.textContent.trim() !== "") {
      return wrapping.textContent.trim();
    }
    const ariaLabel = field.getAttribute("aria-label");
    if (ariaLabel !== null && ariaLabel.trim() !== "") return ariaLabel.trim();
    return null;
  }

  const forms: Record<string, unknown>[] = [];
  const formNodes = Array.from(document.querySelectorAll("form"));
  for (let index = 0; index < formNodes.length; index++) {
    const form = formNodes[index]!;
    const fields: Record<string, unknown>[] = [];
    for (const field of Array.from(form.querySelectorAll("input,select,textarea"))) {
      const tag = field.tagName.toLowerCase();
      const type = (field.getAttribute("type") || "").toLowerCase();
      if (tag === "input" && (type === "hidden" || type === "submit" || type === "button" || type === "reset" || type === "image")) {
        continue;
      }
      if (!isVisible(field)) continue;
      fields.push({
        tag,
        type: type === "" ? null : type,
        name: field.getAttribute("name"),
        label: labelForField(field),
        required: field.hasAttribute("required") || field.getAttribute("aria-required") === "true",
      });
    }
    const elementKeys: string[] = [];
    for (const [element, key] of keyByElement) {
      if (form.contains(element)) elementKeys.push(key);
    }
    forms.push({
      key: `form_${index}`,
      action: form.getAttribute("action"),
      method: form.getAttribute("method"),
      name: form.getAttribute("name"),
      fields,
      elementKeys,
    });
  }

  return { elements, headings, forms };
}