// Hooks into the PDF reader itself: the popup over selected text, the
// right-click menu on the page, and the right-click menu on annotations.

import { getSession, type Focus } from "./session";
import { unwatchAnnotationPopups, watchAnnotationPopup, type PopupAction, type PopupAnnotation } from "./annotation-popup";
import { revealPane } from "./pane";
import { sendToClaude, type Passage } from "./claude";
import { addHighlightWithComment, appendToAnnotationComment, getPin, setPin } from "./writeback";

type Handler = (event: any) => void;
const handlers: [string, Handler][] = [];

const NO_TEXT = "(an image or note annotation)";

const POPUP_ACTIONS: PopupAction[] = [
  { label: "Discuss", run: (reader, a) => discuss(reader, popupFocus(a)) },
  {
    label: "Send to Claude",
    run: (reader, a) =>
      send(reader, {
        ...popupFocus(a),
        pageIndex: pageIndexOf(a.position),
        // Annotations embedded in the PDF file have no Zotero item to link to.
        annotationKey: annotationByKey(reader, a.id) ? a.id : undefined,
      }),
  },
];

export function registerReaderHooks(pluginID: string): void {
  on(pluginID, "renderTextSelectionPopup", ({ reader, doc, params, append }) => {
    const selection = params.annotation;
    const row = doc.createElement("div");
    row.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;padding:4px 0 2px;";
    row.append(
      popupButton(doc, "Discuss", () => discuss(reader, selectionFocus(selection))),
      popupButton(doc, "Send to Claude", () => send(reader, selectionPassage(selection)))
    );
    if (getPin()) {
      row.append(
        popupButton(doc, "Add pinned point as comment", () => attachPin(reader, selection))
      );
    }
    append(row);
  });

  // The popup on an existing highlight. The toolbar event is just the signal
  // that a reader has opened; readers already open are picked up here.
  const watch = (reader: any) => watchAnnotationPopup(reader, POPUP_ACTIONS, popupButton);
  on(pluginID, "renderToolbar", ({ reader }) => watch(reader));
  for (const reader of Zotero.Reader._readers ?? []) {
    try {
      watch(reader);
    } catch (e: any) {
      log(`annotation popup: ${e?.message || e}`);
    }
  }

  // The page's right-click menu doesn't receive the selection, so read it
  // from the reader's own selection-popup state. That's internal to the
  // reader; if it moves, these items just don't appear and the popup
  // buttons above still work.
  on(pluginID, "createViewContextMenu", ({ reader, append }) => {
    const selection = currentSelection(reader);
    if (!selection?.text) return;
    append({
      label: "Discuss with Reading Partner",
      onCommand: () => discuss(reader, selectionFocus(selection)),
    });
    append({
      label: "Send to Claude",
      onCommand: () => send(reader, selectionPassage(selection)),
    });
    if (getPin()) {
      append({
        label: "Add pinned point as comment",
        onCommand: () => attachPin(reader, selection),
      });
    }
  });

  on(pluginID, "createAnnotationContextMenu", ({ reader, params, append }) => {
    if (params.ids.length !== 1) return;
    const annotation = annotationByKey(reader, params.ids[0]);
    if (!annotation) return;
    append({
      label: "Discuss with Reading Partner",
      onCommand: () =>
        discuss(reader, annotationFocus(annotation)),
    });
    append({
      label: "Send to Claude",
      onCommand: () => send(reader, annotationPassage(annotation)),
    });
    const pin = getPin();
    if (pin) {
      append({
        label: "Append pinned point to comment",
        onCommand: () => {
          appendToAnnotationComment(annotation, pin.text)
            .then(() => {
              getSession(reader.itemID).recordPinnedPoint({
                text: pin.text,
                passage: annotation.annotationText || "",
                pageLabel: annotation.annotationPageLabel || undefined,
              });
              setPin(null);
            })
            .catch((e: any) => log(`append failed: ${e?.message || e}`));
        },
      });
    }
  });
}

export function unregisterReaderHooks(): void {
  for (const [type, handler] of handlers) Zotero.Reader.unregisterEventListener(type, handler);
  handlers.length = 0;
  unwatchAnnotationPopups();
}

function on(pluginID: string, type: string, handler: Handler): void {
  const safe: Handler = (event) => {
    try {
      handler(event);
    } catch (e: any) {
      log(`${type} handler error: ${e?.message || e}`);
    }
  };
  Zotero.Reader.registerEventListener(type, safe, pluginID);
  handlers.push([type, safe]);
}

function popupButton(doc: Document, label: string, onClick: () => void): HTMLElement {
  const b = doc.createElement("button");
  b.textContent = label;
  b.style.cssText =
    "font:inherit;font-size:12px;padding:2px 8px;border-radius:4px;" +
    "border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;cursor:default;";
  b.addEventListener("click", onClick);
  return b;
}

function selectionFocus(selection: any): Focus {
  return { text: String(selection.text || "").trim(), pageLabel: selection.pageLabel || undefined };
}

function selectionPassage(selection: any): Passage {
  return { ...selectionFocus(selection), pageIndex: pageIndexOf(selection.position) };
}

function annotationPassage(annotation: any): Passage {
  let position: any;
  try {
    position = JSON.parse(annotation.annotationPosition);
  } catch {
    /* no page in the link */
  }
  return { ...annotationFocus(annotation), pageIndex: pageIndexOf(position), annotationKey: annotation.key };
}

function annotationFocus(annotation: any): Focus {
  return {
    text: annotation.annotationText || NO_TEXT,
    pageLabel: annotation.annotationPageLabel || undefined,
    comment: annotation.annotationComment || undefined,
  };
}

function popupFocus(a: PopupAnnotation): Focus {
  return { text: a.text || NO_TEXT, pageLabel: a.pageLabel || undefined, comment: a.comment || undefined };
}

// EPUB and snapshot positions have no page index.
function pageIndexOf(position: any): number | undefined {
  return typeof position?.pageIndex === "number" ? position.pageIndex : undefined;
}

function currentSelection(reader: any): any {
  const state = reader._internalReader?._state;
  return state?.primaryViewSelectionPopup?.annotation ?? state?.secondaryViewSelectionPopup?.annotation;
}

function annotationByKey(reader: any, key: string): any {
  const attachment = Zotero.Items.get(reader.itemID);
  return attachment && Zotero.Items.getByLibraryAndKey(attachment.libraryID, key);
}

// Closes the selection popup, as the reader does after its own actions.
// Internal API; if it moves, the popup just stays open.
function clearSelection(reader: any): void {
  try {
    reader._internalReader?._lastView?.clearSelection?.();
  } catch {
    /* ignore */
  }
}

function discuss(reader: any, focus: Focus): void {
  clearSelection(reader);
  getSession(reader.itemID).setDraftFocus(focus);
  revealPane();
}

function send(reader: any, passage: Passage): void {
  const attachment = Zotero.Items.get(reader.itemID);
  clearSelection(reader);
  sendToClaude(attachment, passage).catch((e: any) => log(`send to Claude failed: ${e?.message || e}`));
}

function attachPin(reader: any, selection: any): void {
  const pin = getPin();
  if (!pin) return;
  const attachment = Zotero.Items.get(reader.itemID);
  clearSelection(reader);
  addHighlightWithComment(attachment, selection, pin.text)
    .then(() => {
      getSession(reader.itemID).recordPinnedPoint({
        text: pin.text,
        passage: String(selection.text || ""),
        pageLabel: selection.pageLabel || undefined,
      });
      setPin(null);
    })
    .catch((e: any) => log(`highlight failed: ${e?.message || e}`));
}

function log(msg: string): void {
  Zotero.debug(`[Reading Partner] ${msg}`);
}
