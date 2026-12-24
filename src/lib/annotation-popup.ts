// Adds our buttons to the popup the reader shows when you click a highlight.
// Zotero has no plugin event for this popup (it does for the text-selection
// one), so watch the reader's document for it and add a row at the bottom. If
// Zotero renames the popup, the row stops appearing and the right-click items
// still work.

const ROW_CLASS = "reading-partner-annotation-actions";

/** The clicked annotation, as the reader itself holds it. */
export interface PopupAnnotation {
  id: string;
  type?: string;
  text?: string;
  comment?: string;
  pageLabel?: string;
  position?: any;
}

export interface PopupAction {
  label: string;
  run: (reader: any, annotation: PopupAnnotation) => void;
}

type MakeButton = (doc: Document, label: string, onClick: () => void) => HTMLElement;

const watched = new Map<Document, MutationObserver>();

export function watchAnnotationPopup(reader: any, actions: PopupAction[], makeButton: MakeButton): void {
  const win = reader._iframeWindow;
  const doc: Document | undefined = win?.document;
  if (!doc?.body || watched.has(doc)) return;

  const decorate = () => {
    for (const popup of Array.from(doc.querySelectorAll(".view-popup.annotation-popup"))) {
      if (popup.querySelector(`.${ROW_CLASS}`)) continue;
      const row = doc.createElement("div");
      row.className = ROW_CLASS;
      row.style.cssText =
        "display:flex;flex-wrap:wrap;gap:6px;padding:6px 8px;border-top:1px solid rgba(128,128,128,.25);";
      for (const { label, run } of actions) {
        // Zotero can reuse the popup for the next highlight you click, so look
        // up which one it's showing when the button is pressed.
        row.append(
          makeButton(doc, label, () => {
            const annotation = shownAnnotation(reader, popup);
            if (annotation) run(reader, annotation);
          })
        );
      }
      popup.append(row);
    }
  };

  const observer: MutationObserver = new win.MutationObserver(decorate);
  observer.observe(doc.body, { childList: true, subtree: true });
  watched.set(doc, observer);
  win.addEventListener("unload", () => unwatch(doc), { once: true });
  decorate();
}

export function unwatchAnnotationPopups(): void {
  for (const doc of [...watched.keys()]) unwatch(doc);
}

function unwatch(doc: Document): void {
  try {
    watched.get(doc)?.disconnect();
    doc.querySelectorAll(`.${ROW_CLASS}`).forEach((row) => row.remove());
  } catch {
    /* the reader has already closed */
  }
  watched.delete(doc);
}

// A split view can have a popup open on each side.
function shownAnnotation(reader: any, popup: Element): PopupAnnotation | undefined {
  const state = reader._internalReader?._state;
  const side = popup.closest(".secondary-view") ? "secondary" : "primary";
  const id = state?.[`${side}ViewAnnotationPopup`]?.annotation?.id;
  // The popup's own copy can be out of date after an edit; the list isn't.
  return id && Array.from((state.annotations ?? []) as PopupAnnotation[]).find((a) => a.id === id);
}
